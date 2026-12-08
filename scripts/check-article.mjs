// 公開前チェック
// 使い方: node scripts/check-article.mjs _magazine/articles/xxx.md [...]
//   引数なしなら全記事をチェックする。
// 結果:
//   不合格(NG)       … 公開しない。直すか中田さんの判断へ
//   要承認(APPROVAL) … チェックは通ったが、自社サービスの内容を含むので中田さんの承認後に公開
//   自動公開OK(AUTO) … 一般的な内容でチェックも合格。そのまま公開してよい
// 終了コード: NGがあれば 1、なければ 0。各記事の判定は最後に JSON で出す。
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "_magazine", "articles");
const CATS = ["uniform", "nutrition", "creative", "field"];

// 自社サービスに触れていると判断する言葉。一般記事に出てきたら要承認に上げる
const SERVICE_WORDS = ["INFIELD", "INBLAZE", "インブレイズ", "インフィールド", "WaveWear", "当社", "弊社", "私たち", "見積もりページ", "サンプル", "納期", "送料"];

// 使ってはいけない表現(断定・効能・最上級)
const BANNED = [
  [/(治る|治す|治ります|完治)/, "病気が治るという表現"],
  [/(痩せる|やせる|痩せます|脂肪が落ち)/, "痩せるという表現"],
  [/(効く|効きます|効果があります|効果抜群)/, "効果を断定する表現"],
  [/(予防できます|予防します|防げます)/, "予防を断定する表現"],
  [/(免疫力(が|を)?(上|高)げ)/, "免疫を高めるという表現"],
  [/(No\.?\s?1|ナンバーワン|日本一|業界一|最安|最高品質|世界一)/i, "最上級の表現"],
  [/(必ず|絶対に?|間違いなく|100%|100％)(?!.*(ありません|ない|しない|できない))/, "断定(必ず・絶対など)"],
  [/(医師も推奨|専門家も推奨|医学的に証明)/, "根拠のない推奨"],
];

const parse = (src, f) => {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z_]+):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^"|"$/g, "");
  }
  return { meta, body: m[2] };
};

const norm = s => (s || "").replace(/[\s　]/g, "").toLowerCase();

function check(file, all) {
  const slug = basename(file, ".md");
  const errors = [], warns = [], reasons = [];
  const parsed = parse(readFileSync(file, "utf8"), file);
  if (!parsed) return { slug, result: "NG", errors: ["先頭の --- 記事情報がない"], warns, reasons };
  const { meta, body } = parsed;
  const text = body.replace(/```[\s\S]*?```/g, "");
  const lines = text.split(/\r?\n/);

  // 必須項目
  for (const k of ["title", "description", "date", "category", "keyword", "answer", "type"])
    if (!meta[k]) errors.push(`${k} がない`);
  if (meta.category && !CATS.includes(meta.category)) errors.push(`category が不正: ${meta.category}`);
  if (meta.type && !["general", "service"].includes(meta.type)) errors.push(`type は general か service: ${meta.type}`);
  if (meta.title && meta.title.length > 45) warns.push(`タイトルが長い(${meta.title.length}字)。32字前後が目安`);
  if (meta.description && (meta.description.length < 60 || meta.description.length > 140)) warns.push(`description は80〜120字が目安(${meta.description.length}字)`);

  // 構成
  const h2 = lines.filter(l => /^## /.test(l));
  if (h2.length < 3) errors.push(`大見出し(##)が3つ未満(${h2.length})`);
  if (!h2.some(l => /よくある質問|Q&A|FAQ/.test(l))) errors.push("「## よくある質問」がない");
  const chars = text.replace(/[#>*`\-|\[\]()\s]/g, "").length;
  if (chars < 1500) errors.push(`本文が短い(${chars}字)。1500字以上`);

  // 禁止表現
  lines.forEach((l, i) => {
    if (/^>/.test(l)) return;
    for (const [re, label] of BANNED) if (re.test(l)) errors.push(`${i + 1}行目: ${label} 「${l.trim().slice(0, 40)}」`);
  });

  // 数値と出典: %・g・mg・kcal・倍 などの数値があるなら sources が必要
  const numeric = lines.filter(l => /\d+(\.\d+)?\s?(%|％|g|mg|kcal|キロカロリー|倍|割)/.test(l));
  if (numeric.length && !meta.sources) errors.push(`数値を含む文が${numeric.length}か所あるのに sources(出典)がない`);

  // 価格: 円の金額があるなら時点の記載が必要。自社の価格なら要承認
  const yen = lines.filter(l => /\d[\d,]*\s?円/.test(l));
  if (yen.length) {
    if (!/\d{4}年\d{1,2}月時点/.test(text)) errors.push("金額があるのに「◯年◯月時点」がない");
    reasons.push(`金額の記載あり(${yen.length}か所)`);
  }

  // 自社サービスへの言及
  const hits = SERVICE_WORDS.filter(w => text.includes(w));
  if (hits.length) reasons.push(`自社サービスの言葉あり: ${hits.join("、")}`);

  // サイト内リンク切れ
  for (const [, href] of text.matchAll(/\]\((\/[^)\s#]*)/g)) {
    const p = href.endsWith("/") ? join(ROOT, href, "index.html") : join(ROOT, href);
    const isArticle = href.match(/^\/magazine\/([a-z0-9-]+)\/$/);
    if (!existsSync(p) && !(isArticle && all.has(isArticle[1]))) errors.push(`リンク切れ: ${href}`);
  }

  // 重複: キーワードかタイトルが既存記事と同じ
  for (const [other, om] of all) {
    if (other === slug) continue;
    if (meta.keyword && norm(om.keyword) === norm(meta.keyword)) errors.push(`キーワードが ${other} と重複`);
    if (meta.title && norm(om.title) === norm(meta.title)) errors.push(`タイトルが ${other} と重複`);
  }

  let result;
  if (errors.length) result = "NG";
  else if (meta.type === "service" || reasons.length) result = "APPROVAL";
  else result = "AUTO";
  if (meta.type === "general" && reasons.length) warns.push("type は general だが自社サービスの内容があるため要承認に変更");
  return { slug, result, errors, warns, reasons };
}

const files = process.argv.slice(2).length
  ? process.argv.slice(2).map(f => join(process.cwd(), f))
  : readdirSync(DIR).filter(f => f.endsWith(".md")).map(f => join(DIR, f));
const all = new Map(readdirSync(DIR).filter(f => f.endsWith(".md")).map(f => {
  const p = parse(readFileSync(join(DIR, f), "utf8"), f);
  return [basename(f, ".md"), p ? p.meta : {}];
}));

const LABEL = { NG: "不合格", APPROVAL: "要承認", AUTO: "自動公開OK" };
const results = files.map(f => check(f, all));
for (const r of results) {
  console.log(`\n■ ${r.slug}: ${LABEL[r.result]}`);
  r.errors.forEach(e => console.log(`  NG  ${e}`));
  r.reasons.forEach(e => console.log(`  承認 ${e}`));
  r.warns.forEach(e => console.log(`  注意 ${e}`));
}
console.log("\nRESULT_JSON " + JSON.stringify(results.map(({ slug, result }) => ({ slug, result }))));
process.exit(results.some(r => r.result === "NG") ? 1 : 0);
