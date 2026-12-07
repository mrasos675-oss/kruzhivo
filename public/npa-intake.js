export const regions = `Республика Адыгея
Республика Алтай
Республика Башкортостан
Республика Бурятия
Республика Дагестан
Донецкая Народная Республика
Республика Ингушетия
Кабардино-Балкарская Республика
Республика Калмыкия
Карачаево-Черкесская Республика
Республика Карелия
Республика Коми
Республика Крым
Луганская Народная Республика
Республика Марий Эл
Республика Мордовия
Республика Саха (Якутия)
Республика Северная Осетия — Алания
Республика Татарстан
Республика Тыва
Удмуртская Республика
Республика Хакасия
Чеченская Республика
Чувашская Республика
Алтайский край
Забайкальский край
Камчатский край
Краснодарский край
Красноярский край
Пермский край
Приморский край
Ставропольский край
Хабаровский край
Амурская область
Архангельская область
Астраханская область
Белгородская область
Брянская область
Владимирская область
Волгоградская область
Вологодская область
Воронежская область
Запорожская область
Ивановская область
Иркутская область
Калининградская область
Калужская область
Кемеровская область — Кузбасс
Кировская область
Костромская область
Курганская область
Курская область
Ленинградская область
Липецкая область
Магаданская область
Московская область
Мурманская область
Нижегородская область
Новгородская область
Новосибирская область
Омская область
Оренбургская область
Орловская область
Пензенская область
Псковская область
Ростовская область
Рязанская область
Самарская область
Саратовская область
Сахалинская область
Свердловская область
Смоленская область
Тамбовская область
Тверская область
Томская область
Тульская область
Тюменская область
Ульяновская область
Херсонская область
Челябинская область
Ярославская область
Москва
Санкт-Петербург
Севастополь
Еврейская автономная область
Ненецкий автономный округ
Ханты-Мансийский автономный округ — Югра
Чукотский автономный округ
Ямало-Ненецкий автономный округ`.split('\n');

export const NPA_TITLE_LIMIT=2000;
const titleOpening=/^(?:об?\s|утверждение\s)/iu;
const operativeOpening=/^(?:\d+[.)]\s|в соответствии\s+с(?:о)?\s+(?:стать[её]й|пунктом|частью|федеральным законом)|руководствуясь|на основании|утвердить|установить|приказываю|постановляю|решил[аи]?(?:\s|:|$)|приложение|утвержден[оаы]?|(?:г|п|с)\.\s|№)/iu;
const governmentDecree=/(?<!\p{L})правительство\s+российской\s+федерации\s+п\s*о\s*с\s*т\s*а\s*н\s*о\s*в\s*л\s*я\s*е\s*т\s*:/iu;

export function inferNpa(text, fileName = '') {
 const lines=text.split(/\r?\n/).map(line=>line.trim().replace(/^#\s+/, '')).filter(Boolean).slice(0,48);
 const kindIndex=lines.findIndex(line=>/^(постановление|распоряжение|приказ|решение|закон|указ)\s*$/iu.test(line.replace(/\s+/g,'')));
 const firstLine=lines[0]||'';
 // A compound law heading must lead the document, never a body citation.
 const compoundLaw=/^закон\s+(?:санкт[‑–—-]петербурга|об?\s)/iu.test(firstLine);
 const rawKind=compoundLaw?'закон':kindIndex<0?'':lines[kindIndex].replace(/\s+/g,'').toLowerCase();
 const titleStart=lines.findIndex(line=>titleOpening.test(line.replace(/^(?:0[0б6]|[ОO]0)(?=\s+утверждении\s)/iu,'Об')));
 const titleLines=[];
 if(titleStart>=0)for(const [index,line] of lines.slice(titleStart,titleStart+32).entries()){
  const value=index===0?line.replace(/^(?:0[0б6]|[ОO]0)(?=\s+утверждении\s)/iu,'Об'):line;
  const boundary=value.search(governmentDecree);
  if(boundary>=0){
   if(boundary)titleLines.push(value.slice(0,boundary).trim());
   break;
  }
  if(operativeOpening.test(value))break;
  titleLines.push(value);
 }
 const title=titleLines.join(' ').replace(/\s+/g,' ');
 const header=lines.slice(0,titleStart>=0?titleStart:12).join(' ');
 const municipalityMatch=header.match(/([\p{L}-]+)\s+(муниципальн(?:ый округ|ого округа|ый район|ого района)|городск(?:ой округ|ого округа)|сельск(?:ое поселение|ого поселения))/iu);
 const capitalize=value=>value.slice(0,1).toUpperCase()+value.slice(1).toLowerCase();
 const cases={'муниципального округа':'муниципальный округ','муниципального района':'муниципальный район','городского округа':'городской округ','сельского поселения':'сельское поселение'};
 const unit=municipalityMatch?.[2].toLowerCase();
 let locality=municipalityMatch?.[1]||'';
 if(cases[unit])locality=locality.replace(/ского$/iu,'ский').replace(/цкого$/iu,'цкий').replace(/ного$/iu,'ный');
 const municipality=locality?capitalize(locality)+' '+(cases[unit]||unit):'';
 const normalized=value=>value.toLowerCase().replaceAll('ё','е');
 const comparable=value=>normalized(value).replace(/ская область$/,'ской област').replace(/цкий автономный округ$/,'цкого автономного округа');
 const filenameTitle=fileName.replace(/\.[^.]+$/,'').replace(/[_]+/g,' ');
 const identifyingTitle=title||firstLine||filenameTitle;
 const issuer=header || firstLine;
 const matchesIn=value=>regions.filter(region=>{
  const source=normalized(value);
  const name=normalized(region),declined=comparable(region);
  if(region==='Санкт-Петербург' && /(?:^|[^а-я])санкт[-‑–—]петербург(?:а|е|у|ом)?(?=$|[^а-я])/u.test(source))return true;
  return new RegExp('(?:^|[^\\p{L}])'+name.replace(/[()]/g,'\\$&')+'(?=$|[^\\p{L}])','u').test(source)||(declined!==name&&source.includes(declined));
 });
 const fromHeader=matchesIn(issuer);
 const matches=fromHeader.length ? fromHeader : matchesIn(identifyingTitle+' '+filenameTitle);
 const region=matches.length===1?matches[0]:'';
 const officialTitle=(issuer+' '+identifyingTitle+' '+filenameTitle).trim();
 const federal=/правительств[оа] российской федерации|президент[а]? российской федерации|^(?:российская федерация\s+)?федеральный (?:конституционный )?закон/iu.test(issuer||filenameTitle);
 const municipal=Boolean(municipality)||/муниципальн(?:ый|ого) (?:округ|район)|городск(?:ой|ого) округ/iu.test(officialTitle);
 const regional=region && /закон|правительств|губернатор|законодательн|постановление|приказ/iu.test(officialTitle);
 const level=federal?'Федеральный':municipal?'Муниципальный':regional?'Региональный':'';

 const kind=({постановление:'Постановление',распоряжение:'Распоряжение',решение:'Решение',приказ:'Приказ',закон:'Закон',указ:'Указ'})[rawKind]||'';
 return {title,kind,level,region:federal?'':region,municipality:federal?'':municipality};
}
