// Spoken English only. Display labels, application names and keyboard input
// retain the exact original characters. Avoid floating-point conversion.
const small="zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens="zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const scales=["","thousand","million","billion","trillion","quadrillion"];
const units = new Map([
  ["B","byte"],["KB","kilobyte"],["kB","kilobyte"],["MB","megabyte"],["GB","gigabyte"],["TB","terabyte"],
  ["KiB","kibibyte"],["MiB","mebibyte"],["GiB","gibibyte"],["TiB","tebibyte"],
  ["kb","kilobit"],["Mb","megabit"],["Gb","gigabit"],["%","percent"],
]);
const digits=s=>Array.from(s,d=>small[Number(d)]).join(" ");
function group(n){
  if(n<20)return small[n];
  if(n<100)return tens[Math.floor(n/10)]+(n%10?"-"+small[n%10]:"");
  return small[Math.floor(n/100)]+" hundred"+(n%100?" and "+group(n%100):"");
}
function whole(n){
  if(n.length>18 || /^0\d/.test(n))return digits(n);
  const words=[];
  for(let i=0;n.length;i++,n=n.slice(0,-3)){
    const value=Number(n.slice(-3));
    if(value)words.unshift(group(value)+(i?" "+scales[i]:""));
  }
  if(words.length>1 && !/hundred|thousand|million|billion|trillion|quadrillion/.test(words.at(-1)))
    return words.slice(0,-1).join(" ")+" and "+words.at(-1);
  return words.join(" ")||"zero";
}
export function spokenWords(text, mode){
  const raw=text.replace(/[−–](?=\d)/g,"-").replace(/(?<=\d)\s*([×x*+÷=\-])\s*(?=\d)/g,
    (_,op)=>" "+({"+":"plus","÷":"divided by","=":"equals","-":"minus"}[op]??"times")+" ");
  const converted=raw.replace(/([+-]?)((?:\d{1,3}(?:,\d{3})+|\d+))(?:\.(\d+))?(?:\s*(%|(?:[KMGT]iB|[kKMGT]B|[kMG]b|B)(?:\/s)?\b))?/g,
    (_,sign,integer,frac,unit)=>{
      const n=integer.replaceAll(",","");
      const value=(sign==="-"?"minus ":sign==="+"?"plus ":"")+whole(n)+(frac?" point "+(mode==="fast"?digits(frac).replaceAll(" ",", "):digits(frac)):"");
      if(!unit)return value;
      const [symbol,rate]=unit.split("/");
      const plural=symbol!=="%" && !(n==="1" && !/[1-9]/.test(frac??""));
      return value+" "+units.get(symbol)+(plural?"s":"")+(rate?" per second":"");
    });
  return converted.replace(/\b([KMGT]iB|[kKMGT]B)(\/s)?\b/g,(_,u,rate)=>units.get(u)+"s"+(rate?" per second":""));
}
