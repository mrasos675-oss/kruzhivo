// The same eligibility rule is used for preview and the immutable run snapshot.
export const includedSources = (sources = []) => sources.filter(s => s.active && s.verified && typeof s.text === 'string' && s.text.trim() && typeof s.revision === 'string' && s.revision.trim());
export const sourceSetKey = sources => JSON.stringify(includedSources(sources).map(({id,title,url,text,revision,applicability}) => ({id,title,url,text,revision,applicability})).sort((a,b) => String(a.id).localeCompare(String(b.id))));
