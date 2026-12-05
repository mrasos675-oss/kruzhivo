import { readFile } from 'node:fs/promises';
import { zipFiles } from '../../server/files.mjs';
// Synthetic document only, generated with macOS textutil. No user NPA data.
const doc = await readFile(new URL('../fixtures/intake.doc',import.meta.url));
const text='Постановление\n1. Заявитель подаёт заявление.';
const rtf=Buffer.from('{\\rtf1\\ansi\\ansicpg1251\\uc1 '+[...text].map(c=>c==='\n'?'\\par ':c.charCodeAt(0)>127?'\\u'+c.charCodeAt(0)+'?':c).join('')+'}');
const docx=zipFiles({'word/document.xml':'<w:document><w:body><w:p><w:r><w:t>'+text+'</w:t></w:r></w:p></w:body></w:document>'});
const odt=zipFiles({mimetype:'application/vnd.oasis.opendocument.text','META-INF/manifest.xml':'<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>','content.xml':'<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>'+text+'</text:p></office:text></office:body></office:document-content>'});
function pdf(pages=['Document text']) {
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(4+i*2)+' 0 R').join(' ')+'] >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
 for(let i=0;i<pages.length;i++){const content=pages[i]?'BT /F1 12 Tf 40 700 Td ('+pages[i]+') Tj ET':'';objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+i*2)+' 0 R >>','<< /Length '+content.length+' >>\nstream\n'+content+'\nendstream');}
 let result='%PDF-1.4\n',offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(result));result+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n';}const xref=Buffer.byteLength(result);result+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';return Buffer.from(result);
}
const fixtures={doc,docx,rtf,odt,pdf:pdf()};

export {fixtures,pdf};
