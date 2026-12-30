// Public UI text only. Never pass customer values through a dictionary.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const root = 'src/components/panel/messages';
const languages = ['en','ar','tr','ru'];
const catalogs = languages.map(code => JSON.parse(fs.readFileSync(path.join(root, code+'.json'),'utf8')));
const keys = Object.keys(catalogs[0]).sort();
const placeholders = text => (text.match(/\{\d+\}/g) || []).sort();
const normalize = text => text.trim().replace(/\s+/g,' ');
const {outputText} = ts.transpileModule(fs.readFileSync(path.join(root,'format.ts'),'utf8'),
  {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}});
const runtime = {};
new Function('exports',outputText)(runtime);
const format = runtime.formatMessage;
assert.equal(format({},' {0} → {1} ',['$&{1}', 'کاربران']), ' $&{1} → کاربران ');
assert.equal(format({'سلام {0}':'Hello {0}'},'  سلام  {0} ',['{0}']), '  Hello {0} ');
assert.equal(format({},'constructor',[]), 'constructor');
assert.equal(format({},'unknown',[]), 'unknown');
for (const [i,catalog] of catalogs.entries()) {
  assert.deepEqual(Object.keys(catalog).sort(),keys, languages[i]+' catalog keys');
  for (const [key,value] of Object.entries(catalog)) {
    assert.ok(value.trim(), key);
    assert.deepEqual(placeholders(value),placeholders(key),languages[i]+' '+key);
    assert.doesNotMatch(value, /[\uFFFD\u2047]|902[0-9]/u,key);
  }
  for(const key of ['پیگیری عملیات کاربران','حجم کل بستهٔ جدید (گیگابایت)','تاریخ انقضا','بدون برچسب','حساب شما فعال نیست','ثبت سابقهٔ مصرف']){
    assert.ok(catalog[key] && format(catalog,key,[])!==key, languages[i]+' '+key);
  }
}
const missing = new Set();
const check = text => {
  if (/[\u0621-\u06FF]/.test(text) && !Object.hasOwn(catalogs[0],normalize(text))) missing.add(normalize(text));
};
for(const file of [
  ...fs.readdirSync('src/components/panel').filter(p=>p.endsWith('.tsx')).map(p=>'src/components/panel/'+p),
  'src/app/page.tsx','src/app/s/[subId]/portal-client.tsx','src/app/guide/mirza-bot/page.tsx',
]) {
  const tree = ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
  function visit(node) {
    if (ts.isCallExpression(node) && ['uiText','translate'].includes(node.expression.getText(tree)) &&
        node.arguments.length && ts.isStringLiteralLike(node.arguments[0])) check(node.arguments[0].text);
    if(ts.isJsxSelfClosingElement(node) && ['T','LocalizedText'].includes(node.tagName.getText(tree)))
      for(const attr of node.attributes.properties)
        if(ts.isJsxAttribute(attr) && attr.name.getText(tree)==='text' && attr.initializer && ts.isStringLiteral(attr.initializer)) check(attr.initializer.text);
    ts.forEachChild(node,visit);
  }
  visit(tree);
}
assert.deepEqual([...missing],[],'missing UI text');
console.log('PASS',languages.length,'catalogs x',keys.length,'messages, placeholders, raw values and UI references');
