

export type Seg = { type: 'text'; text: string } | { type: 'code'; lang: string; code: string; closed: boolean };





export function splitFences(src: string): Seg[] {
  const out: Seg[] = [];
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  let text: string[] = [];
  let code: string[] | null = null;
  let lang = '';
  const flushText = () => {
    const t = text.join('\n');
    if (t.trim()) out.push({ type: 'text', text: t });
    text = [];
  };
  for (const line of lines) {
    const open = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/.exec(line);
    if (code === null) {
      if (open) {
        flushText();
        code = [];
        lang = (open[2] ?? '').toLowerCase();
      } else text.push(line);
    } else if (/^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) {
      out.push({ type: 'code', lang, code: code.join('\n'), closed: true });
      code = null;
    } else code.push(line);
  }
  if (code !== null) out.push({ type: 'code', lang, code: code.join('\n'), closed: false });
  else flushText();
  return out;
}

export type TokKind = 'kw' | 'str' | 'com' | 'num' | 'var' | 'fn' | 'txt';
export interface Tok {
  k: TokKind;
  s: string;
}

const JS = 'const let var function return if else for while do switch case break continue new class extends import export from default async await try catch finally throw typeof instanceof in of void yield interface type enum implements public private protected readonly static as true false null undefined this super'.split(' ');
const PY = 'def class return if elif else for while in not and or is import from as with try except finally raise pass break continue lambda yield global nonlocal True False None async await self'.split(' ');
const PS = 'function param if elseif else foreach for while do switch return break continue try catch finally throw begin process end in $true $false $null'.split(' ');
const SH = 'if then elif else fi for while do done case esac function return in echo exit export local set unset cd source'.split(' ');
const CLIKE = 'int long short float double char bool boolean byte string String void public private protected static final class struct enum interface namespace using package import return if else for while do switch case break continue new this null true false try catch finally throw throws const let mut fn pub impl trait match use mod func go defer chan var type extends implements'.split(' ');
const SQL = 'select from where insert into values update set delete create table alter drop join left right inner outer on group by order having limit as and or not null primary key'.split(' ');

const FAMILY: Record<string, { kw: Set<string>; line: RegExp | null; block: RegExp | null; ci?: boolean; vars?: boolean }> = {
  js: { kw: new Set(JS), line: /\/\/[^\n]*/y, block: /\/\*[\s\S]*?(?:\*\/|$)/y },
  py: { kw: new Set(PY), line: /#[^\n]*/y, block: null },
  ps: { kw: new Set(PS), line: /#[^\n]*/y, block: /<#[\s\S]*?(?:#>|$)/y, ci: true, vars: true },
  sh: { kw: new Set(SH), line: /#[^\n]*/y, block: null, vars: true },
  c: { kw: new Set(CLIKE), line: /\/\/[^\n]*/y, block: /\/\*[\s\S]*?(?:\*\/|$)/y },
  sql: { kw: new Set(SQL), line: /--[^\n]*/y, block: /\/\*[\s\S]*?(?:\*\/|$)/y, ci: true },
  json: { kw: new Set(['true', 'false', 'null']), line: null, block: null },
};
const ALIAS: Record<string, string> = {
  js: 'js', javascript: 'js', jsx: 'js', ts: 'js', typescript: 'js', tsx: 'js', mjs: 'js', node: 'js',
  py: 'py', python: 'py', ps: 'ps', ps1: 'ps', powershell: 'ps', pwsh: 'ps',
  sh: 'sh', bash: 'sh', shell: 'sh', zsh: 'sh', cmd: 'sh', bat: 'sh', batch: 'sh',
  c: 'c', cpp: 'c', 'c++': 'c', cs: 'c', csharp: 'c', java: 'c', go: 'c', rust: 'c', rs: 'c', kotlin: 'c', php: 'c', swift: 'c',
  sql: 'sql', json: 'json', jsonc: 'json',
};

export const LANG_LABEL: Record<string, string> = { js: 'JavaScript / TypeScript', py: 'Python', ps: 'PowerShell', sh: 'Shell', c: 'Code', sql: 'SQL', json: 'JSON' };
export const familyOf = (lang: string): string | null => ALIAS[lang.toLowerCase()] ?? null;
export const isPowerShell = (lang: string): boolean => familyOf(lang) === 'ps';

const STR = /"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\]|\\[\s\S])*`?/y;
const NUM = /\b(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/iy;
const WORD = /[A-Za-z_$][\w$-]*/y;
const VAR = /\$[A-Za-z_][\w:]*|\$\{[^}\n]*\}|%[A-Za-z_]\w*%/y;


export function tokenize(code: string, lang: string): Tok[] {
  const fam = familyOf(lang);
  const def = fam ? FAMILY[fam] : undefined;
  if (!def) return [{ k: 'txt', s: code }];
  const toks: Tok[] = [];
  const push = (k: TokKind, s: string) => {
    const last = toks[toks.length - 1];
    if (last && last.k === k) last.s += s;
    else toks.push({ k, s });
  };
  let i = 0;
  const m = (re: RegExp): string | null => {
    re.lastIndex = i;
    const r = re.exec(code);
    return r && r.index === i && r[0].length > 0 ? r[0] : null;
  };
  while (i < code.length) {
    let t: string | null;
    if (def.block && (t = m(def.block))) push('com', t);
    else if (def.line && (t = m(def.line))) push('com', t);
    else if ((t = m(STR))) push('str', t);
    else if (def.vars && (t = m(VAR))) push('var', t);
    else if ((t = m(NUM))) push('num', t);
    else if ((t = m(WORD))) {
      const w = def.ci ? t.toLowerCase() : t;
      const next = code[i + t.length];
      const isCmdlet = fam === 'ps' && /^[A-Za-z]+-[A-Za-z]+$/.test(t);
      push(def.kw.has(w) ? 'kw' : isCmdlet || next === '(' ? 'fn' : 'txt', t);
    } else {
      t = code[i]!;
      push('txt', t);
    }
    i += t.length;
  }
  return toks;
}
