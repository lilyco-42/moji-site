// Offline operator tool. Its input must come from verified account ownership records.
import {readFileSync,writeFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
export function plan(rows) {
  if (!Array.isArray(rows)) throw Error("Expected an array");
  const byOld=new Map(),byOwner=new Map(), statements=[];
  for (const [i,row] of rows.entries()) {
    const {site,legacy,subject}=row??{};
    if(typeof site!=="string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(site) ||
       typeof legacy!=="string" || !/^[a-zA-Z0-9_:.@-]{1,128}$/.test(legacy) ||
       typeof subject!=="string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(subject) ||
       Object.keys(row).length!==3) throw Error("Invalid row "+(i+1));
    const old=site+"/"+legacy, owner=site+"/"+subject;
    if(byOld.get(old)===subject) continue;
    if(byOld.has(old)||byOwner.has(owner)) throw Error("Conflict at row "+(i+1));
    byOld.set(old,subject);
    byOwner.set(owner,legacy);
    statements.push(`INSERT INTO links(site,legacy,subject) SELECT '${site}','${legacy}','${subject}' WHERE NOT EXISTS (SELECT 1 FROM links WHERE site='${site}' AND legacy='${legacy}' AND subject='${subject}');`);
  }
  return statements;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const rows=JSON.parse(readFileSync(process.argv[2],"utf8"));
  const sql=plan(rows);
  console.log({rows:rows.length,unique:sql.length,duplicates:rows.length-sql.length});
  if(process.argv[3]==="--write" && process.argv[4])
    writeFileSync(process.argv[4],sql.join("\n")+"\n",{flag:"wx",mode:0o600});
}
