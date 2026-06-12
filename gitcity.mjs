#!/usr/bin/env node
/**
 * GitCity — экспорт истории git-репозитория для визуализатора.
 *
 * Запуск из корня репозитория:
 *   node gitcity.mjs [--out gitcity.json] [--max-commits N] [--ref HEAD]
 *
 * Результат (gitcity.json) перетащите на страницу визуализатора.
 * Зависимостей нет, нужен только git в PATH.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { writeFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';

const SEP = '\u0001'; // разделитель полей в --pretty
const REC = '\u0002'; // маркер начала коммита

function help() {
  console.log(`GitCity — экспорт истории репозитория для визуализатора.

Использование (из корня git-репозитория):
  node gitcity.mjs [--out gitcity.json] [--max-commits N] [--ref HEAD]

  --out, -o          имя выходного файла (по умолчанию gitcity.json)
  --max-commits, -n  оставить только N последних коммитов
  --ref              ветка или коммит, чья история экспортируется (по умолчанию HEAD)

Полученный файл откройте в визуализаторе (viewer/index.html).`);
}

function fail(msg) {
  console.error('✖ ' + msg);
  process.exit(1);
}

const opts = { out: 'gitcity.json', max: 0, ref: 'HEAD' };
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' || a === '-o') opts.out = argv[++i];
    else if (a === '--max-commits' || a === '-n') opts.max = Math.max(0, parseInt(argv[++i], 10) || 0);
    else if (a === '--ref') opts.ref = argv[++i];
    else if (a === '-h' || a === '--help') { help(); process.exit(0); }
    else { console.error('Неизвестный аргумент: ' + a + '\n'); help(); process.exit(1); }
  }
  if (!opts.out) fail('Опция --out требует значения.');
  if (!opts.ref) fail('Опция --ref требует значения.');
}

function git(args) {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.error) fail('Не удалось запустить git: ' + r.error.message);
  return r.status === 0 ? r.stdout.trim() : null;
}

// git экранирует пути со спецсимволами в C-строки: "\320\272..." — раскодируем
function unquote(p) {
  if (p.length < 2 || p[0] !== '"' || p[p.length - 1] !== '"') return p;
  const s = p.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch !== '\\') {
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b);
      continue;
    }
    const n = s[++i];
    if (n >= '0' && n <= '7') {
      let oct = n;
      while (oct.length < 3 && s[i + 1] >= '0' && s[i + 1] <= '7') oct += s[++i];
      bytes.push(parseInt(oct, 8));
    } else {
      const map = { n: 10, t: 9, r: 13, b: 8, f: 12, a: 7, v: 11, '"': 34, '\\': 92 };
      bytes.push(map[n] !== undefined ? map[n] : n.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

const collapseSlashes = (p) => p.replace(/\/{2,}/g, '/').replace(/^\//, '');

// numstat при -M пишет переименования как "dir/{old => new}/file" или "old => new"
function resolveRename(raw) {
  const m = raw.match(/^(.*?)\{(.*?) => (.*?)\}(.*)$/);
  if (m) return [collapseSlashes(m[1] + m[2] + m[4]), collapseSlashes(m[1] + m[3] + m[4])];
  const i = raw.indexOf(' => ');
  if (i !== -1) return [raw.slice(0, i), raw.slice(i + 4)];
  return null;
}

// --- проверки репозитория ---
const top = git(['rev-parse', '--show-toplevel']);
if (top === null) fail('Здесь нет git-репозитория. Запустите команду из корня репозитория.');
if (git(['rev-parse', '--verify', '--quiet', opts.ref + '^{commit}']) === null) {
  fail(`В «${opts.ref}» нет ни одного коммита. Пустой репозиторий?`);
}
const repoName = basename(top);
const refName = git(['rev-parse', '--abbrev-ref', opts.ref]) || opts.ref;

// --- состояние ---
const authors = [];               // [{n: имя}]
const authorIdx = new Map();      // email|name -> id
const files = [];                 // [{p: актуальный путь}]
const pathToId = new Map();       // путь -> id (удалённые остаются: дом восстановится на том же участке)
const sizes = [];                 // текущий размер (строк) по id
const commits = [];
let cur = null;
let parsed = 0;

function authorId(name, email) {
  const key = (email || name || 'unknown').toLowerCase();
  let id = authorIdx.get(key);
  if (id === undefined) {
    id = authors.length;
    authors.push({ n: name || email || 'unknown' });
    authorIdx.set(key, id);
  }
  return id;
}

function fileId(path) {
  let id = pathToId.get(path);
  if (id === undefined) {
    id = files.length;
    files.push({ p: path });
    sizes.push(0);
    pathToId.set(path, id);
  }
  return id;
}

function flush() {
  if (!cur) return;
  commits.push({
    h: cur.h, t: cur.t, a: cur.a, m: cur.m,
    f: [...cur.touched.entries()],
    d: [...cur.dels],
  });
  cur = null;
  if (++parsed % 2000 === 0) process.stderr.write(`\r  коммитов обработано: ${parsed}`);
}

function handleLine(line) {
  if (line.startsWith(REC)) {
    flush();
    const parts = line.slice(1).split(SEP);
    cur = {
      h: (parts[0] || '').slice(0, 10),
      t: parseInt(parts[1], 10) || 0,
      a: authorId(parts[2], parts[3]),
      m: (parts.slice(4).join(SEP) || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) || '(без сообщения)',
      touched: new Map(),
      dels: new Set(),
    };
    return;
  }
  if (!cur) return;

  const ns = line.match(/^(\d+|-)\t(\d+|-)\t(.*)$/);
  if (ns) {
    let raw = ns[3];
    let path, oldPath = null;
    const ren = raw.includes(' => ') ? resolveRename(raw) : null;
    if (ren) { oldPath = unquote(ren[0]); path = unquote(ren[1]); }
    else path = unquote(raw);

    let id;
    if (oldPath !== null && pathToId.has(oldPath)) {
      id = pathToId.get(oldPath);          // переименование: дом сохраняет личность
      pathToId.delete(oldPath);
      pathToId.set(path, id);
      files[id].p = path;
    } else {
      id = fileId(path);
    }
    const add = ns[1] === '-' ? 0 : parseInt(ns[1], 10);
    const del = ns[2] === '-' ? 0 : parseInt(ns[2], 10);
    sizes[id] = Math.max(0, sizes[id] + add - del);
    cur.touched.set(id, sizes[id]);
    cur.dels.delete(id);
    return;
  }

  const del = line.match(/^ delete mode \d+ (.*)$/);
  if (del) {
    const id = pathToId.get(unquote(del[1]));
    if (id !== undefined) {
      sizes[id] = 0;
      cur.touched.delete(id);
      cur.dels.add(id);
    }
  }
  // " create mode", " rename ... (NN%)", " mode change" — информация уже учтена через numstat
}

// --- основной проход: один стриминговый git log ---
const child = spawn('git', [
  '-c', 'core.quotepath=false',
  'log', opts.ref, '--reverse', '-M', '--numstat', '--summary', '--no-color',
  `--pretty=format:${REC}%H${SEP}%at${SEP}%aN${SEP}%aE${SEP}%s`,
  '--', // иначе git спотыкается о ref, совпадающий с именем файла/каталога
], { cwd: top, stdio: ['ignore', 'pipe', 'pipe'] });

let gitErr = '';
child.stderr.on('data', (d) => { gitErr += d; });

const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
rl.on('line', handleLine);

child.on('close', (code) => {
  if (code !== 0) fail('git log завершился с ошибкой:\n' + gitErr.slice(-2000));
  flush();
  if (parsed >= 2000) process.stderr.write('\n');
  if (commits.length === 0) fail('История пуста — экспортировать нечего.');

  // хронология: стабильная сортировка по времени (размеры уже посчитаны в топологическом порядке)
  commits.sort((a, b) => a.t - b.t);
  const sliced = opts.max > 0 && commits.length > opts.max ? commits.slice(-opts.max) : commits;

  const out = {
    v: 1,
    repo: repoName,
    ref: refName,
    generated: new Date().toISOString(),
    authors,
    files,
    commits: sliced,
  };
  writeFileSync(opts.out, JSON.stringify(out));

  const kb = (statSync(opts.out).size / 1024).toFixed(0);
  const span = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
  const first = sliced[0].t, last = sliced[sliced.length - 1].t;
  console.log(`✔ Готово: ${opts.out} (${kb} КБ)`);
  console.log(`  репозиторий: ${repoName} @ ${refName}`);
  console.log(`  коммитов: ${sliced.length}${opts.max && commits.length > sliced.length ? ` (из ${commits.length}, взяты последние)` : ''}`);
  console.log(`  файлов за историю: ${files.length}, авторов: ${authors.length}`);
  console.log(`  период: ${span(first)} — ${span(last)}`);
  console.log('  Теперь перетащите этот файл на страницу визуализатора.');
});
