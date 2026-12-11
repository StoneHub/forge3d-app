// OpenSCAD language constants for syntax highlighting and completion.
// The full evaluator was removed in Slice 0 (bloat cut); rendering happens
// in the native OpenSCAD process, not in JavaScript.

export const KEYWORDS = new Set(['module','function','if','else','for','let','each','include','use','true','false','undef']);
export const BUILTINS = new Set(['cube','sphere','cylinder','polyhedron','circle','square','polygon','text','linear_extrude','rotate_extrude','translate','rotate','scale','mirror','multmatrix','color','offset','hull','minkowski','union','difference','intersection','render','projection','surface','import','resize','children','echo','assert','concat','lookup','str','chr','ord','search','version','len','log','ln','pow','sqrt','exp','abs','sign','sin','cos','tan','asin','acos','atan','atan2','floor','ceil','round','min','max','norm','cross','rands','PI']);