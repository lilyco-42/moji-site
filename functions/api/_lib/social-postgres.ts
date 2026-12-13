import postgres from "postgres";
type Arg = string | number | boolean | null;
type Execute = (query:string, args:Arg[]) => PromiseLike<unknown>;

export function postgresStatement(source:string) {
  let index=0;
  return source.replace(/\?(\d+)?/g, (_, n: string | undefined) => "$" + (n ?? String(++index)))
    .replace(/\b(social_users|social_sessions|social_auth_limits|moji_social_works|moji_social_reactions|moji_social_comments|moji_social_user_emails|moji_social_email_codes|moji_social_email_limits|moji_social_recommendation_preferences|moji_social_user_bans|moji_social_admin_audit|moji_social_lilyco_accounts|lilyco_wallets|lilyco_wallet_ledger|lilyco_entitlements|lilyco_orders|lilyco_payment_intents)\b/g,"moji_social.$1");
}
class Statement {
  readonly source:string;
  readonly execute:Execute;
  readonly values:Arg[];
  constructor(source:string, execute:Execute, values:Arg[]=[]) {
    this.source=source; this.execute=execute; this.values=values;
  }
  bind(...values:Arg[]) { return new Statement(this.source,this.execute,values); }
  async query<T>(exec=this.execute) {
    const rows=await exec(postgresStatement(this.source),this.values) as Array<T>&{count:number};
    return {success:true as const,results:[...rows],meta:{changes:rows.count??0}};
  }
  async first<T>() { return (await this.query<T>()).results[0]??null; }
  all<T>() { return this.query<T>(); }
  run() { return this.query(); }
}
export function openSocialPostgres(connection:string, localDev=false, routed=false) {
  const url=new URL(connection);
  if (!["postgres:","postgresql:"].includes(url.protocol) || !url.hostname) throw new Error("Invalid database URL");
  const loopback=/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
  if (loopback && !localDev) throw new Error("Local DB is only for development");
  url.searchParams.delete("sslmode");
  const sql=postgres(url.toString(),{max:1,prepare:false,connect_timeout:3,ssl:(loopback||routed)?"disable":"verify-full",onnotice:()=>{}});
  const exec:Execute=(q,v)=>sql.unsafe(q,v);
  const db={
    prepare:(q:string)=>new Statement(q,exec),
    batch:(rows:Statement[])=>sql.begin(async tx=>{
      const exec:Execute=(q,v)=>tx.unsafe(q,v);
      const results=[];
      for(const row of rows) results.push(await row.query(exec));
      return results;
    }),
  } as unknown as D1Database;
  return {db,close:()=>sql.end({timeout:1})};
}
