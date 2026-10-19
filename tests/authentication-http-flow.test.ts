import assert from "node:assert/strict";
import test from "node:test";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient, type Prisma } from "../app/generated/prisma/client";
import {
  createAuthenticationChallengeLifecycleService,
  type VerifiedAuthenticationChallenge,
} from "../lib/identity/authentication-challenge-lifecycle";
import {
  parseAuthenticationOtpKeyring,
  type AuthenticationChallengePurpose,
} from "../lib/identity/authentication-challenge";
import { createAuthenticationEmailDeliveryService } from "../lib/identity/authentication-email-delivery";
import type { AuthenticationEmailMessage } from "../lib/identity/authentication-email";
import { createAuthenticationHttpHandlers, LOGOUT_ALL_RECENT_AUTHENTICATION_MS } from "../lib/identity/authentication-http";
import type { AuthenticationRateLimitResult } from "../lib/identity/authentication-rate-limit";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { SessionSecurityError } from "../lib/identity/session";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionInTransaction, createSessionLifecycleService, revokeSessionInTransaction } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";

const now = new Date("2030-01-02T03:04:05.000Z");
const origin = "https://numt.example";
const configuration = parseSessionSecurityConfiguration({applicationOrigin:origin,environment:"production"});
const otpKeys = parseAuthenticationOtpKeyring({activeKeyVersion:"test",encodedKeys:`test:${Buffer.alloc(32,7).toString("base64")}`});
const csrfKeys = parseCsrfKeyring({activeKeyVersion:"test",encodedKeys:`test:${Buffer.alloc(32,8).toString("base64")}`});

function post(path:string,body:unknown,headers:Record<string,string>={}) {
  return new Request(`${origin}${path}`,{method:"POST",headers:{origin,"sec-fetch-site":"same-origin","content-type":"application/json",...headers},body:JSON.stringify(body)});
}

async function json(response:Response){return response.json() as Promise<Record<string,unknown>>;}

function assertPublicChallengeBody(body:Record<string,unknown>) {
  assert.deepEqual(Object.keys(body).sort(),["ok","selector"]);
  assert.equal(body.ok,true);
  assert.match(String(body.selector),/^[A-Za-z0-9_-]{22}$/);
  return body.selector as string;
}

async function fixture(run:(context:Awaited<ReturnType<typeof makeFixture>>)=>Promise<void>){
  const context=await makeFixture();
  try {await run(context);} finally {await context.db.$disconnect();context.temp.cleanup();}
}

async function makeFixture(){
  const temp=createDisposableTestDatabase("numt-auth-http-");
  deployCommittedMigrations(process.cwd(),temp);
  const db=new PrismaClient({adapter:new PrismaBetterSqlite3({url:temp.databaseUrl})});
  await db.user.createMany({data:[{id:"active"},{id:"other"},{id:"disabled",status:"DISABLED",disabledAt:now}]});
  await db.userEmail.createMany({data:[
    {id:"active-email",userId:"active",displayEmail:"Active@Example.test",normalizedEmail:"active@example.test",verifiedAt:now,isPrimary:true},
    {id:"other-email",userId:"other",displayEmail:"other@example.test",normalizedEmail:"other@example.test",verifiedAt:now,isPrimary:true},
    {id:"disabled-email",userId:"disabled",displayEmail:"disabled@example.test",normalizedEmail:"disabled@example.test",verifiedAt:now,isPrimary:true},
  ]});
  const challenges=createAuthenticationChallengeLifecycleService({database:db,getKeyring:()=>otpKeys});
  const messages:AuthenticationEmailMessage[]=[];
  const delivery=createAuthenticationEmailDeliveryService({database:db,challenges,getSender:()=>({async sendOtp(message){messages.push(message);return {kind:"ACCEPTED" as const,providerName:"fake",providerMessageId:"message"};}})});
  const sessions=createSessionLifecycleService({database:db});
  const cookieWrites:Array<{token:string;sessionId:string}>=[];
  let cookieClears=0;
  const requestSessions=createSessionRequestService({lifecycleService:sessions,getConfiguration:()=>configuration,getCsrfKeyring:()=>csrfKeys,renewCookie:async(token,session)=>{cookieWrites.push({token,sessionId:session.id});}});
  const deferred:Array<()=>Promise<void>>=[];
  let rateResult:AuthenticationRateLimitResult={kind:"ALLOWED"};
  let rateSequence:AuthenticationRateLimitResult[]=[];
  let currentNow=now;
  const rateKeys:string[][]=[];
  const dependencies={database:db,challenges,emailDelivery:delivery,sessions,sessionRequests:requestSessions,limiter:{async check(input:{keys:readonly string[]}){rateKeys.push([...input.keys]);return rateSequence.shift()??rateResult;}},trustedNetworkKey:()=>"trusted-network",getConfiguration:()=>configuration,defer(task:()=>Promise<void>){deferred.push(task);},setSessionCookie:async(token:string,session:{id:string})=>{cookieWrites.push({token,sessionId:session.id});},clearSessionCookie:async()=>{cookieClears++;},createCsrfToken:(sessionId:string)=>createSessionCsrfToken(sessionId,csrfKeys),createSessionInTransaction,revokeSessionInTransaction,now:()=>currentNow};
  const handlers=createAuthenticationHttpHandlers(dependencies);
  return {temp,db,challenges,delivery,sessions,handlers,dependencies,messages,deferred,cookieWrites,rateKeys,setRate(value:AuthenticationRateLimitResult){rateResult=value;},setRateSequence(...values:AuthenticationRateLimitResult[]){rateSequence=[...values];},setNow(value:Date){currentNow=value;},cookieClears(){return cookieClears;},requestSessions};
}

async function requestOtp(context:Awaited<ReturnType<typeof makeFixture>>,email="active@example.test"){
  const response=await context.handlers.requestChallenge(post("/api/auth/challenges",{email}));
  assert.equal(response.status,202);
  const selector=assertPublicChallengeBody(await json(response));
  const task=context.deferred.shift();
  assert.ok(task);
  await task();
  const message=context.messages.at(-1)!;
  const otp=message.text.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/)![0];
  const challenge=await context.db.authenticationChallenge.findFirstOrThrow({where:{normalizedEmail:email.toLowerCase(),status:"ACTIVE"}});
  assert.equal(selector,challenge.selector);
  return {otp,selector,challenge};
}

test("challenge request is generic and defers provider work after durable issuance",()=>fixture(async context=>{
  const known=await context.handlers.requestChallenge(post("/api/auth/challenges",{email:"active@example.test"}));
  assert.equal(await context.db.authenticationChallenge.count(),1);
  assert.equal(context.messages.length,0);
  const unknown=await context.handlers.requestChallenge(post("/api/auth/challenges",{email:"unknown@example.test"}));
  const disabled=await context.handlers.requestChallenge(post("/api/auth/challenges",{email:"disabled@example.test"}));
  assert.equal(known.status,202);assert.equal(unknown.status,202);assert.equal(disabled.status,202);
  const knownBody=await json(known);
  const unknownBody=await json(unknown);
  const disabledBody=await json(disabled);
  const knownSelector=assertPublicChallengeBody(knownBody);
  const unknownSelector=assertPublicChallengeBody(unknownBody);
  const disabledSelector=assertPublicChallengeBody(disabledBody);
  assert.equal(JSON.stringify(knownBody).length,JSON.stringify(unknownBody).length);
  assert.equal(JSON.stringify(knownBody).length,JSON.stringify(disabledBody).length);
  assert.notEqual(knownSelector,unknownSelector);
  assert.notEqual(knownSelector,disabledSelector);
  assert.notEqual(unknownSelector,disabledSelector);
  assert.equal((await context.db.authenticationChallenge.findUnique({where:{selector:knownSelector}}))?.userId,"active");
  assert.equal(await context.db.authenticationChallenge.findUnique({where:{selector:unknownSelector}}),null);
  assert.equal(await context.db.authenticationChallenge.findUnique({where:{selector:disabledSelector}}),null);
  assert.equal(await context.db.authenticationChallenge.count(),1);
  assert.equal(await context.db.session.count(),0);
  assert.equal(context.deferred.length,1);
  await context.deferred[0]();
  assert.equal(context.messages.length,1);
}));

test("synchronous deferred-scheduling failure keeps the account-sensitive response generic",()=>fixture(async context=>{
  const failing=createAuthenticationHttpHandlers({...context.dependencies,defer(){throw new Error("controlled scheduling failure");}});
  const known=await failing.requestChallenge(post("/api/auth/challenges",{email:"active@example.test"}));
  const unknown=await failing.requestChallenge(post("/api/auth/challenges",{email:"unknown@example.test"}));
  assert.equal(known.status,202);assert.equal(unknown.status,202);
  const knownBody=await json(known);
  const unknownBody=await json(unknown);
  assertPublicChallengeBody(knownBody);
  assertPublicChallengeBody(unknownBody);
  assert.equal(JSON.stringify(knownBody).length,JSON.stringify(unknownBody).length);
  assert.equal(await context.db.authenticationChallenge.count(),1);
  assert.equal(context.messages.length,0);
}));

test("decoy selectors cannot authenticate or create persistent authority",()=>fixture(async context=>{
  const real=await requestOtp(context);
  const unknownResponse=await context.handlers.requestChallenge(post("/api/auth/challenges",{email:"unknown@example.test"}));
  const disabledResponse=await context.handlers.requestChallenge(post("/api/auth/challenges",{email:"disabled@example.test"}));
  const unknownSelector=assertPublicChallengeBody(await json(unknownResponse));
  const disabledSelector=assertPublicChallengeBody(await json(disabledResponse));

  for (const selector of [unknownSelector,disabledSelector]) {
    const verification=await context.handlers.verifyChallenge(post("/api/auth/challenges/verify",{selector,otp:real.otp}));
    assert.equal(verification.status,401);
    assert.deepEqual(await json(verification),{error:"INVALID_OR_EXPIRED_CHALLENGE"});
  }

  assert.equal(await context.db.authenticationChallenge.count(),1);
  assert.equal(await context.db.session.count(),0);
  assert.equal(await context.db.user.count(),3);
  assert.equal(await context.db.userEmail.count(),3);
}));

test("public challenge route cannot select account establishment and rate limiting fails boundedly",()=>fixture(async context=>{
  const purpose=await context.handlers.requestChallenge(post("/api/auth/challenges",{email:"active@example.test",purpose:"ACCOUNT_ESTABLISHMENT"}));
  assert.equal(purpose.status,400);
  assert.deepEqual(await json(purpose),{error:"INVALID_REQUEST"});
  context.setRate({kind:"DENIED"});
  const denied=await context.handlers.requestChallenge(post("/api/auth/challenges",{email:"active@example.test"}));
  assert.equal(denied.status,429);
  assert.deepEqual(await json(denied),{error:"RATE_LIMITED"});
  assert.equal(await context.db.authenticationChallenge.count(),0);
  context.setRate({kind:"UNAVAILABLE"});
  const unavailable=await context.handlers.requestChallenge(post("/api/auth/challenges",{email:"active@example.test"}));
  assert.equal(unavailable.status,503);
  assert.deepEqual(await json(unavailable),{error:"AUTHENTICATION_UNAVAILABLE"});
}));

test("verification atomically consumes proof, establishes verifier-only session, cookie, and CSRF",()=>fixture(async context=>{
  const issued=await requestOtp(context);
  const response=await context.handlers.verifyChallenge(post("/api/auth/challenges/verify",{selector:issued.selector,otp:issued.otp}));
  assert.equal(response.status,200);
  const body=await json(response);
  assert.deepEqual(body.user,{id:"active"});
  assert.equal(typeof body.csrfToken,"string");
  assert.equal(context.cookieWrites.length,1);
  assert.ok(!JSON.stringify(body).includes(context.cookieWrites[0].token));
  const stored=await context.db.session.findFirstOrThrow();
  assert.ok(stored.tokenVerifier.byteLength>0);
  assert.ok(!JSON.stringify(stored).includes(context.cookieWrites[0].token));
  assert.equal((await context.db.authenticationChallenge.findUniqueOrThrow({where:{id:issued.challenge.id}})).status,"CONSUMED");
  assert.equal(await context.db.activationCredential.count(),0);
  assert.equal(await context.db.tournamentIdentity.count(),0);
  assert.equal(await context.db.tournamentMembership.count(),0);
  const replay=await context.handlers.verifyChallenge(post("/api/auth/challenges/verify",{selector:issued.selector,otp:issued.otp}));
  assert.equal(replay.status,401);
  assert.equal(await context.db.session.count(),1);
}));

test("cross-site verification cannot consume proof or establish a session",()=>fixture(async context=>{
  const issued=await requestOtp(context);
  const response=await context.handlers.verifyChallenge(post("/api/auth/challenges/verify",{selector:issued.selector,otp:issued.otp},{origin:"https://attacker.example","sec-fetch-site":"cross-site"}));
  assert.equal(response.status,403);
  assert.equal((await context.db.authenticationChallenge.findUniqueOrThrow({where:{id:issued.challenge.id}})).status,"ACTIVE");
  assert.equal(await context.db.session.count(),0);
  assert.equal(context.cookieWrites.length,0);
}));

test("verification rate-limit denial precedes challenge consumption",()=>fixture(async context=>{
  const issued=await requestOtp(context);
  context.setRate({kind:"DENIED"});
  const response=await context.handlers.verifyChallenge(post("/api/auth/challenges/verify",{selector:issued.selector,otp:issued.otp}));
  assert.equal(response.status,429);
  assert.equal((await context.db.authenticationChallenge.findUniqueOrThrow({where:{id:issued.challenge.id}})).status,"ACTIVE");
  assert.equal(await context.db.session.count(),0);
  assert.equal(context.rateKeys.at(-1)?.length,2);
}));

test("verification applies request throttling before selector lookup and user throttling afterward",()=>fixture(async context=>{
  let lookups=0;
  const denied=createAuthenticationHttpHandlers({...context.dependencies,database:{authenticationChallenge:{findUnique:async()=>{lookups++;return null;}}} as unknown as PrismaClient,limiter:{async check(){return {kind:"DENIED"};}}});
  assert.equal((await denied.verifyChallenge(post("/api/auth/challenges/verify",{selector:"unknown",otp:"AAAA-AAAA"}))).status,429);
  assert.equal(lookups,0);

  const issued=await requestOtp(context);
  context.setRateSequence({kind:"ALLOWED"},{kind:"DENIED"});
  const userDenied=await context.handlers.verifyChallenge(post("/api/auth/challenges/verify",{selector:issued.selector,otp:issued.otp}));
  assert.equal(userDenied.status,401);
  assert.deepEqual(await json(userDenied),{error:"INVALID_OR_EXPIRED_CHALLENGE"});
  assert.equal((await context.db.authenticationChallenge.findUniqueOrThrow({where:{id:issued.challenge.id}})).status,"ACTIVE");
}));

test("account-specific verification throttling cannot distinguish real and decoy selectors",()=>fixture(async context=>{
  const issued=await requestOtp(context);
  const consumedSelectors:string[]=[];
  let sessionResolutions=0;
  const handlers=createAuthenticationHttpHandlers({
    ...context.dependencies,
    challenges:{
      ...context.challenges,
      async consume<T>(input:{
        selector:string;
        otp:string;
        expectedPurpose:AuthenticationChallengePurpose;
        now?:Date;
        onConsumed:(context:{transaction:Prisma.TransactionClient;challenge:VerifiedAuthenticationChallenge})=>Promise<T>;
      }){
        consumedSelectors.push(input.selector);
        return context.challenges.consume(input);
      },
    },
    sessionRequests:{
      ...context.requestSessions,
      async resolveAuthenticatedRequest(...args:Parameters<typeof context.requestSessions.resolveAuthenticatedRequest>){
        sessionResolutions++;
        return context.requestSessions.resolveAuthenticatedRequest(...args);
      },
    },
  });

  context.setRateSequence({kind:"ALLOWED"},{kind:"DENIED"});
  const real=await handlers.verifyChallenge(post("/api/auth/challenges/verify",{selector:issued.selector,otp:"BBBB-BBBB"}));

  context.setRateSequence({kind:"ALLOWED"},{kind:"ALLOWED"});
  const decoy=await handlers.verifyChallenge(post("/api/auth/challenges/verify",{selector:"decoy-selector",otp:"BBBB-BBBB"}));

  assert.equal(real.status,401);
  assert.equal(decoy.status,real.status);
  assert.deepEqual(await json(decoy),await json(real));
  assert.equal(sessionResolutions,0);
  assert.equal(consumedSelectors.length,2);
  assert.ok(consumedSelectors.every(selector=>selector.length===23));
  assert.ok(!consumedSelectors.includes(issued.selector));
  assert.ok(!consumedSelectors.includes("decoy-selector"));
  assert.equal((await context.db.authenticationChallenge.findUniqueOrThrow({where:{id:issued.challenge.id}})).status,"ACTIVE");
}));

test("session infrastructure failure aborts verification before proof consumption",()=>fixture(async context=>{
  const issued=await requestOtp(context);
  const failing=createAuthenticationHttpHandlers({...context.dependencies,sessionRequests:{...context.requestSessions,async resolveAuthenticatedRequest(){throw new SessionSecurityError("SESSION_STORE_FAILED");}}});
  const response=await failing.verifyChallenge(post("/api/auth/challenges/verify",{selector:issued.selector,otp:issued.otp}));
  assert.equal(response.status,503);
  assert.equal((await context.db.authenticationChallenge.findUniqueOrThrow({where:{id:issued.challenge.id}})).status,"ACTIVE");
  assert.equal(await context.db.session.count(),0);
  assert.equal(context.cookieWrites.length,0);
}));

test("session creation failure rolls challenge consumption back",()=>fixture(async context=>{
  const issued=await requestOtp(context);
  const previous=await context.sessions.createForUser({userId:"active",now});
  const failing=createAuthenticationHttpHandlers({...context.dependencies,
    setSessionCookie:async()=>assert.fail("no cookie"),createCsrfToken:()=>"unused",
    createSessionInTransaction:async()=>{throw new Error("controlled failure");},revokeSessionInTransaction,now:()=>now,
  });
  const response=await failing.verifyChallenge(post("/api/auth/challenges/verify",{selector:issued.selector,otp:issued.otp},{cookie:`${configuration.cookieName}=${previous.token}`}));
  assert.equal(response.status,503);
  assert.equal((await context.db.authenticationChallenge.findUniqueOrThrow({where:{id:issued.challenge.id}})).status,"ACTIVE");
  assert.equal(await context.db.session.count(),1);
  assert.equal((await context.db.session.findUniqueOrThrow({where:{id:previous.session.id}})).revokedAt,null);
}));

test("post-commit cookie failure revokes the newly established session",()=>fixture(async context=>{
  const issued=await requestOtp(context);
  const failing=createAuthenticationHttpHandlers({...context.dependencies,setSessionCookie:async()=>{throw new Error("controlled cookie failure");}});
  const response=await failing.verifyChallenge(post("/api/auth/challenges/verify",{selector:issued.selector,otp:issued.otp}));
  assert.equal(response.status,503);
  assert.equal((await context.db.authenticationChallenge.findUniqueOrThrow({where:{id:issued.challenge.id}})).status,"CONSUMED");
  const session=await context.db.session.findFirstOrThrow();
  assert.equal(session.revokeReason,"SECURITY_ROTATION");
}));

test("successful sign-in rotates only the presented browser session",()=>fixture(async context=>{
  const old=await context.sessions.createForUser({userId:"active",now});
  const other=await context.sessions.createForUser({userId:"active",now});
  const issued=await requestOtp(context);
  const response=await context.handlers.verifyChallenge(post("/api/auth/challenges/verify",{selector:issued.selector,otp:issued.otp},{cookie:`${configuration.cookieName}=${old.token}`}));
  assert.equal(response.status,200);
  assert.equal((await context.db.session.findUniqueOrThrow({where:{id:old.session.id}})).revokeReason,"SECURITY_ROTATION");
  assert.equal((await context.db.session.findUniqueOrThrow({where:{id:other.session.id}})).revokedAt,null);
  assert.equal(await context.db.session.count({where:{userId:"active",revokedAt:null}}),2);
}));

test("me returns global identity and logout requires exact session CSRF",()=>fixture(async context=>{
  const session=await context.sessions.createForUser({userId:"active",now});
  const cookie=`${configuration.cookieName}=${session.token}`;
  const me=await context.handlers.me(new Request(`${origin}/api/auth/me`,{headers:{cookie}}));
  assert.equal(me.status,200);
  const meBody=await json(me);
  assert.deepEqual(meBody.user,{id:"active"});
  assert.ok(!("role" in meBody));
  const wrong=await context.handlers.logout(post("/api/auth/logout",{}, {cookie,"x-numt-csrf":"wrong"}));
  assert.equal(wrong.status,403);
  assert.equal((await context.db.session.findUniqueOrThrow({where:{id:session.session.id}})).revokedAt,null);
  const success=await context.handlers.logout(post("/api/auth/logout",{}, {cookie,"x-numt-csrf":String(meBody.csrfToken)}));
  assert.equal(success.status,200);
  assert.equal((await context.db.session.findUniqueOrThrow({where:{id:session.session.id}})).revokeReason,"LOGOUT");
  assert.equal(context.cookieClears(),1);
  const stale=await context.handlers.logout(post("/api/auth/logout",{}, {cookie}));
  assert.equal(stale.status,200);
  assert.equal(context.cookieClears(),2);
}));

test("me clears a dead cookie and uses existing controlled refresh semantics",()=>fixture(async context=>{
  const invalid=await context.handlers.me(new Request(`${origin}/api/auth/me`,{headers:{cookie:`${configuration.cookieName}=invalid`}}));
  assert.equal(invalid.status,401);
  assert.deepEqual(await json(invalid),{authenticated:false});
  assert.equal(context.cookieClears(),1);

  const session=await context.sessions.createForUser({userId:"active",now});
  context.setNow(new Date(now.getTime()+30*60_000));
  const response=await context.handlers.me(new Request(`${origin}/api/auth/me`,{headers:{cookie:`${configuration.cookieName}=${session.token}`}}));
  assert.equal(response.status,200);
  assert.equal(context.cookieWrites.at(-1)?.sessionId,session.session.id);
  const refreshed=await context.db.session.findUniqueOrThrow({where:{id:session.session.id}});
  assert.ok(refreshed.lastSeenAt>session.session.lastSeenAt);
}));

test("session-store failure returns 503 without clearing cookies or reporting logout success",()=>fixture(async context=>{
  const failingRequests={...context.requestSessions,async resolveAuthenticatedRequest(){throw new SessionSecurityError("SESSION_STORE_FAILED");},async issueCsrfTokenForAuthenticatedRequest(){throw new SessionSecurityError("SESSION_STORE_FAILED");}};
  const failing=createAuthenticationHttpHandlers({...context.dependencies,sessionRequests:failingRequests});
  assert.equal((await failing.me(new Request(`${origin}/api/auth/me`))).status,503);
  assert.equal(context.cookieClears(),0);
  const logout=await failing.logout(post("/api/auth/logout",{}));
  assert.equal(logout.status,503);
  assert.equal(context.cookieClears(),0);
}));

test("cross-site logout cannot revoke a valid session",()=>fixture(async context=>{
  const session=await context.sessions.createForUser({userId:"active",now});
  const csrf=createSessionCsrfToken(session.session.id,csrfKeys);
  const request=post("/api/auth/logout",{}, {cookie:`${configuration.cookieName}=${session.token}`,"x-numt-csrf":csrf,origin:"https://attacker.example","sec-fetch-site":"cross-site"});
  assert.equal((await context.handlers.logout(request)).status,403);
  assert.equal((await context.db.session.findUniqueOrThrow({where:{id:session.session.id}})).revokedAt,null);
}));

test("logout-all requires recent proof and revokes only one user's devices",()=>fixture(async context=>{
  const current=await context.sessions.createForUser({userId:"active",now});
  await context.sessions.createForUser({userId:"active",now});
  const other=await context.sessions.createForUser({userId:"other",now});
  const cookie=`${configuration.cookieName}=${current.token}`;
  const csrf=createSessionCsrfToken(current.session.id,csrfKeys);
  const rejected=await context.handlers.logoutAll(post("/api/auth/logout-all",{}, {cookie,"x-numt-csrf":"wrong"}));
  assert.equal(rejected.status,403);
  assert.equal(await context.db.session.count({where:{userId:"active",revokedAt:null}}),2);
  const response=await context.handlers.logoutAll(post("/api/auth/logout-all",{}, {cookie,"x-numt-csrf":csrf}));
  assert.equal(response.status,200);
  assert.equal(await context.db.session.count({where:{userId:"active",revokedAt:null}}),0);
  assert.equal((await context.db.session.findUniqueOrThrow({where:{id:other.session.id}})).revokedAt,null);
}));

test("logout-all rejects old authentication without revocation",async()=>{
  const context=await makeFixture();
  try {
    const oldNow=new Date(now.getTime()-LOGOUT_ALL_RECENT_AUTHENTICATION_MS-1);
    const session=await context.sessions.createForUser({userId:"active",now:oldNow});
    const cookie=`${configuration.cookieName}=${session.token}`;
    const csrf=createSessionCsrfToken(session.session.id,csrfKeys);
    const response=await context.handlers.logoutAll(post("/api/auth/logout-all",{}, {cookie,"x-numt-csrf":csrf}));
    assert.equal(response.status,401);
    assert.deepEqual(await json(response),{error:"REAUTHENTICATION_REQUIRED"});
    assert.equal((await context.db.session.findUniqueOrThrow({where:{id:session.session.id}})).revokedAt,null);
  } finally {await context.db.$disconnect();context.temp.cleanup();}
});
