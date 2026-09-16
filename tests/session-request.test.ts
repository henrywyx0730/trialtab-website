import assert from "node:assert/strict";
import test from "node:test";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../app/generated/prisma/client";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import { parseSessionSecurityConfiguration, sessionCookieOptions } from "../lib/identity/session-cookie";
import { parseCsrfKeyring, verifySessionCsrfToken } from "../lib/identity/csrf";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";

const now = new Date("2030-01-01T00:00:00Z");
test("request facade supports reload, rejected-request isolation and cookie renewal", async () => {
  const temporary = createDisposableTestDatabase("numt-session-request-");
  deployCommittedMigrations(process.cwd(),temporary);
  const db = new PrismaClient({adapter:new PrismaBetterSqlite3({url:temporary.databaseUrl})});
  try {
    await db.user.create({data:{id:"u"}});
    const lifecycle = createSessionLifecycleService({database:db});
    const issued = await lifecycle.createForUser({userId:"u",now});
    const config = parseSessionSecurityConfiguration({applicationOrigin:"https://numt.example",environment:"production"});
    const ring = parseCsrfKeyring({activeKeyVersion:"test",encodedKeys:`test:${Buffer.alloc(32,1).toString("base64")}`});
    const renewals: Date[] = [];
    const service = createSessionRequestService({lifecycleService:lifecycle,getConfiguration:()=>config,getCsrfKeyring:()=>ring,renewCookie:async (token,session,configuration,time) => {
      assert.ok(token === issued.token);
      renewals.push(sessionCookieOptions(session,configuration,time).expires);
    }});
    const cookie = `${config.cookieName}=${issued.token}`;
    const contextRequest = new Request("https://numt.example/api/future-context",{headers:{cookie}});
    const first = await service.issueCsrfTokenForAuthenticatedRequest(contextRequest,now);
    const second = await service.issueCsrfTokenForAuthenticatedRequest(contextRequest,now);
    assert.ok(first.csrfToken !== second.csrfToken);
    assert.equal(verifySessionCsrfToken(second.csrfToken,issued.session.id,ring),true);
    const before = await db.session.findUniqueOrThrow({where:{id:issued.session.id}});
    const later = new Date(now.getTime()+30*60_000);
    await assert.rejects(service.validateAuthenticatedRequestMutation(new Request("https://numt.example/api/future",{method:"POST",headers:{cookie,origin:"https://attacker.example"}}),later),{code:"CSRF_REJECTED"});
    await assert.rejects(service.validateAuthenticatedRequestMutation(contextRequest,later),{code:"CSRF_REJECTED"});
    assert.deepEqual(await db.session.findUniqueOrThrow({where:{id:before.id}}),before);
    assert.equal(renewals.length,0);
    const mutation = new Request("https://numt.example/api/future",{method:"POST",headers:{cookie,origin:config.applicationOrigin,"sec-fetch-site":"same-origin","content-type":"application/json","x-numt-csrf":first.csrfToken}});
    for (let hours=1;hours<=12;hours++) await service.validateAuthenticatedRequestMutation(mutation,new Date(now.getTime()+hours*60*60_000));
    assert.ok(renewals.at(-1)!.getTime() > issued.session.idleExpiresAt.getTime());
    assert.equal((await service.resolveAuthenticatedRequest(contextRequest,issued.session.idleExpiresAt)).kind,"VALID");
    await lifecycle.revoke({sessionId:issued.session.id,reason:"LOGOUT",now:new Date(now.getTime()+12*60*60_000)});
    await assert.rejects(service.validateAuthenticatedRequestMutation(mutation,new Date(now.getTime()+12*60*60_000)),{code:"SESSION_REVOKED"});
  } finally {await db.$disconnect();temporary.cleanup();}
});

test("revocation between request validation and refresh fails closed", async () => {
  const temporary = createDisposableTestDatabase("numt-session-request-race-");
  deployCommittedMigrations(process.cwd(),temporary);
  const db = new PrismaClient({adapter:new PrismaBetterSqlite3({url:temporary.databaseUrl})});
  try {
    await db.user.create({data:{id:"u"}});
    const lifecycle = createSessionLifecycleService({database:db});
    const issued = await lifecycle.createForUser({userId:"u",now});
    const config = parseSessionSecurityConfiguration({applicationOrigin:"https://numt.example",environment:"production"});
    const ring = parseCsrfKeyring({activeKeyVersion:"test",encodedKeys:`test:${Buffer.alloc(32,1).toString("base64")}`});
    let resolutions=0;
    const service = createSessionRequestService({getConfiguration:()=>config,getCsrfKeyring:()=>ring,renewCookie:async ()=>assert.fail("Revoked request must not renew a cookie"),lifecycleService:{resolveToken:async input => {
      resolutions++;
      if (resolutions===3) await lifecycle.revoke({sessionId:issued.session.id,reason:"LOGOUT",now:input.now});
      return lifecycle.resolveToken(input);
    }}});
    const cookie=`${config.cookieName}=${issued.token}`;
    const context=await service.issueCsrfTokenForAuthenticatedRequest(new Request(config.applicationOrigin,{headers:{cookie}}),now);
    const request=new Request(config.applicationOrigin,{method:"POST",headers:{cookie,origin:config.applicationOrigin,"sec-fetch-site":"same-origin","content-type":"application/json","x-numt-csrf":context.csrfToken}});
    await assert.rejects(service.validateAuthenticatedRequestMutation(request,new Date(now.getTime()+30*60_000)),{code:"SESSION_REVOKED"});
  } finally {await db.$disconnect();temporary.cleanup();}
});

test("cookie-renewal failure is bounded and a throttled retry still renews the cookie", async () => {
  const temporary=createDisposableTestDatabase("numt-session-cookie-retry-");
  deployCommittedMigrations(process.cwd(),temporary);
  const db=new PrismaClient({adapter:new PrismaBetterSqlite3({url:temporary.databaseUrl})});
  try {
    await db.user.create({data:{id:"u"}});
    const lifecycle=createSessionLifecycleService({database:db});
    const issued=await lifecycle.createForUser({userId:"u",now});
    const config=parseSessionSecurityConfiguration({applicationOrigin:"https://numt.example",environment:"production"});
    const ring=parseCsrfKeyring({activeKeyVersion:"test",encodedKeys:`test:${Buffer.alloc(32,1).toString("base64")}`});
    let writes=0;
    let expiry:Date|undefined;
    const service=createSessionRequestService({lifecycleService:lifecycle,getConfiguration:()=>config,getCsrfKeyring:()=>ring,renewCookie:async (_,session,configuration,time)=>{
      writes++;
      if(writes===1) throw new Error("Controlled cookie writer failure");
      expiry=sessionCookieOptions(session,configuration,time).expires;
    }});
    const cookie=`${config.cookieName}=${issued.token}`;
    const context=await service.issueCsrfTokenForAuthenticatedRequest(new Request(config.applicationOrigin,{headers:{cookie}}),now);
    const request=new Request(config.applicationOrigin,{method:"POST",headers:{cookie,origin:config.applicationOrigin,"sec-fetch-site":"same-origin","content-type":"application/json","x-numt-csrf":context.csrfToken}});
    const later=new Date(now.getTime()+30*60_000);
    await assert.rejects(service.validateAuthenticatedRequestMutation(request,later),{code:"INVALID_COOKIE"});
    const before=await db.session.findUniqueOrThrow({where:{id:issued.session.id}});
    const retry=await service.validateAuthenticatedRequestMutation(request,later);
    assert.equal(retry.refreshed,false);
    assert.equal(writes,2);
    assert.equal(expiry?.getTime(),before.idleExpiresAt.getTime());
    assert.deepEqual(await db.session.findUniqueOrThrow({where:{id:before.id}}),before);
  } finally {await db.$disconnect();temporary.cleanup();}
});
