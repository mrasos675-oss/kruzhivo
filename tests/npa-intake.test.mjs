import test from 'node:test';
import assert from 'node:assert/strict';
import { inferNpa, regions } from '../public/npa-intake.js';
import { extractDocx, zipFiles } from '../server/files.mjs';

test('Extracts the full multiline title and municipal details from a DOCX', () => {
 const lines=['АДМИНИСТРАЦИЯ','ВОЛОВСКОГО МУНИЦИПАЛЬНОГО ОКРУГА','ТУЛЬСКОЙ ОБЛАСТИ','П О С Т А Н О В Л Е Н И Е','Об утверждении стандарта','внутреннего муниципального финансового контроля','1. Утвердить стандарт','Приложение'];
 const xml='<w:document><w:body>'+lines.map(text=>'<w:p><w:r><w:t>'+text+'</w:t></w:r></w:p>').join('')+'</w:body></w:document>';
 const text=extractDocx(zipFiles({'word/document.xml':xml}));
 assert.deepEqual(text.split('\n'),lines);
 assert.deepEqual(inferNpa(text),{title:'Об утверждении стандарта внутреннего муниципального финансового контроля',kind:'Постановление',level:'Муниципальный',region:'Тульская область',municipality:'Воловский муниципальный округ'});
 assert.equal(new Set(regions).size,89);
});

test('Leaves unknown metadata blank', () => {
 assert.deepEqual(inferNpa('АДМИНИСТРАЦИЯ\n1. Текст документа'),{title:'',kind:'',level:'',region:'',municipality:''});
});

test('Suggests jurisdiction from the title, leaves ambiguous regions for manual choice',()=>{
 assert.equal(inferNpa('Закон Санкт-Петербурга\nО бюджете').level,'Региональный');
 assert.equal(inferNpa('Закон Санкт-Петербурга\nО бюджете').region,'Санкт-Петербург');
 assert.equal(inferNpa('ФЕДЕРАЛЬНЫЙ ЗАКОН\nО бюджете').level,'Федеральный');
 assert.equal(inferNpa('','Постановление_Московской области.pdf').region,'Московская область');
 assert.equal(inferNpa('Соглашение Тульской области и Московской области').region,'');
});

test('Statutory title stops before the operative text and preserves long wrapped headings',()=>{
 const heading=['00 утверждении Правил внесения изменений',
  ...Array.from({length:11},()=> 'об использовании бюджетных ассигнований на исполнение государственных контрактов'),
  'в целях увеличения бюджетных ассигнований',
  'в соответствии с условиями заключённых контрактов'];
 const header=['Правительство Российской Федерации','Постановление','Москва'];
 const result=inferNpa([...header,...heading,'В соответствии со статьей 5 Федерального закона','1. Утвердить правила'].join('\n'));
 assert.equal(result.title,['Об утверждении Правил внесения изменений',...heading.slice(1)].join(' '));
 assert.ok(result.title.length>500);
 assert.equal(inferNpa([...header,'О внесении изменений','в постановление Правительства','Правительство Российской Федерации п остановляет:','Утвердить прилагаемые изменения'].join('\n')).title,
  'О внесении изменений в постановление Правительства');
});
