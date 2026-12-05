import test from 'node:test';
import assert from 'node:assert/strict';
import {inferNpa} from '../public/npa-intake.js';

test('Leading compound law heading proposes an editable document kind',()=>{
 for(const heading of ['ЗАКОН САНКТ-ПЕТЕРБУРГА ОБ ОБРАЗОВАНИИ','Закон Санкт-Петербурга\nОб образовании','ЗАКОН\nОб образовании','Закон об образовании'])
  assert.equal(inferNpa(heading+'\nСтатья 1.').kind,'Закон');
});
test('Body citations and ordinary mentions do not propose a law kind',()=>{
 for(const text of ['Об утверждении порядка\n1. Применяется Закон Санкт-Петербурга об образовании','Об утверждении порядка\nЗАКОН САНКТ-ПЕТЕРБУРГА ОБ ОБРАЗОВАНИИ','Закон применяется в указанных случаях','Законодательство об образовании'])
  assert.equal(inferNpa(text).kind,'');
 assert.equal(inferNpa('ПОСТАНОВЛЕНИЕ\nОб утверждении\nЗАКОН САНКТ-ПЕТЕРБУРГА ОБ ОБРАЗОВАНИИ').kind,'Постановление');
});
