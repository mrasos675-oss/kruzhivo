import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const context=vm.createContext({});
vm.runInContext(source.slice(source.indexOf('function runErrorText('),source.indexOf('function documentActionLog(')),context);
test('Interrupted check before the first result does not claim saved stages or absence of findings',()=>{
 const text=context.runErrorText({stages:{analyst:'failed',reviewer:'not_started',editor:'not_started'},findings:[]});
 assert.match(text,/Документ сохранён/);assert.match(text,/Аналитик/);assert.match(text,/Замечания ещё не сформированы/);assert.doesNotMatch(text,/Сохранены результаты этапов/);assert.match(text,/вывод об отсутствии замечаний сделать нельзя/);
});
test('Interrupted check describes actual saved stages and findings',()=>{
 const text=context.runErrorText({stages:{analyst:'completed',reviewer:'failed',editor:'not_started'},findings:[{},{}]});
 assert.match(text,/Полный ответ этапа «Проверяющий» не получен/);assert.match(text,/Сохранены результаты этапов: Аналитик\./);assert.match(text,/Сохранено замечаний: 2/);assert.doesNotMatch(text,/ещё не сформированы/);
});
test('Error panel has one error heading and no unconditional partial-results panel',()=>{
 const page=source.slice(source.indexOf('function errorPage('),source.indexOf('function findingReviewSummaryHtml('));
 assert.equal((page.match(/notice\('Ошибка'/g)||[]).length,1);assert.doesNotMatch(page,/Частичные результаты сохранены|notice\(labels/);
});
