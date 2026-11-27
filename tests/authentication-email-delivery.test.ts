import assert from "node:assert/strict";
import test from "node:test";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../app/generated/prisma/client";
import { parseAuthenticationOtpKeyring, verifyAuthenticationOtpVerifier } from "../lib/identity/authentication-challenge";
import { createAuthenticationChallengeLifecycleService } from "../lib/identity/authentication-challenge-lifecycle";
import { createAuthenticationEmailDeliveryService, AuthenticationEmailDeliveryError } from "../lib/identity/authentication-email-delivery";
import type { AuthenticationEmailMessage, AuthenticationEmailSender } from "../lib/identity/authentication-email";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";

const now=new Date("2030-01-02T03:04:05.000Z");
const ring=parseAuthenticationOtpKeyring({activeKeyVersion:"test",encodedKeys:`test:${Buffer.alloc(32,7).toString("base64")}`});

async function fixture(run:(context:{db:PrismaClient;messages:AuthenticationEmailMessage[];service:ReturnType<typeof createAuthenticationEmailDeliveryService>;challengeService:ReturnType<typeof createAuthenticationChallengeLifecycleService>;setSender(sender:AuthenticationEmailSender):void})=>Promise<void>){
  const temp=createDisposableTestDatabase("numt-auth-email-");deployCommittedMigrations(process.cwd(),temp);
  const db=new PrismaClient({adapter:new PrismaBetterSqlite3({url:temp.databaseUrl})});
  const challengeService=createAuthenticationChallengeLifecycleService({database:db,getKeyring:()=>ring});
  const messages:AuthenticationEmailMessage[]=[];
  let sender:AuthenticationEmailSender={async sendOtp(message){messages.push(message);return {kind:"ACCEPTED",providerName:"fake",providerMessageId:"message-1"};}};
  const service=createAuthenticationEmailDeliveryService({database:db,challenges:challengeService,getSender:()=>sender});
  try {
    await db.user.createMany({data:[{id:"active"},{id:"disabled",status:"DISABLED",disabledAt:now}]});
    await db.userEmail.createMany({data:[{id:"active-email",userId:"active",displayEmail:"Active@Example.test",normalizedEmail:"active@example.test",verifiedAt:now,isPrimary:true},{id:"disabled-email",userId:"disabled",displayEmail:"disabled@example.test",normalizedEmail:"disabled@example.test",verifiedAt:now,isPrimary:true}]});
    await run({db,messages,service,challengeService,setSender(value){sender=value;}});
  } finally {await db.$disconnect();temp.cleanup();}
}

async function expectCode(promise:Promise<unknown>,code:string){await assert.rejects(promise,error=>{assert.ok(error instanceof AuthenticationEmailDeliveryError);assert.equal(error.code,code);assert.doesNotMatch(`${error.message}${JSON.stringify(error)}`,/cause|verifier|otp|api.?key/i);return true;});}

test("SIGN_IN issues and sends one challenge without establishing authority",()=>fixture(async({db,messages,service})=>{
  const before={sessions:await db.session.count(),users:await db.user.count(),emails:await db.userEmail.count(),activation:await db.activationCredential.count(),attempts:await db.invitationDeliveryAttempt.count(),events:await db.invitationDeliveryProviderEvent.count()};
  const outcome=await service.issueAndSend({purpose:"SIGN_IN",email:" Active@EXAMPLE.test ",now});
  assert.equal(outcome.kind,"ACCEPTED");assert.equal(messages.length,1);assert.equal(messages[0].recipientEmail,"Active@Example.test");assert.equal(messages[0].purpose,"SIGN_IN");
  assert.equal(messages[0].idempotencyKey,`numt-auth-otp:${outcome.challenge.id}`);assert.match(messages[0].text,/[A-Z2-9]{4}-[A-Z2-9]{4}/);
  const stored=await db.authenticationChallenge.findUniqueOrThrow({where:{id:outcome.challenge.id}});
  const sentOtp=messages[0].text.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/)![0];
  assert.equal(verifyAuthenticationOtpVerifier({selector:stored.selector,purpose:"SIGN_IN",normalizedEmail:stored.normalizedEmail,otp:sentOtp},stored.verifier,ring.keys.get(stored.verifierKeyVersion)!),true);
  assert.deepEqual({sessions:await db.session.count(),users:await db.user.count(),emails:await db.userEmail.count(),activation:await db.activationCredential.count(),attempts:await db.invitationDeliveryAttempt.count(),events:await db.invitationDeliveryProviderEvent.count()},before);
}));

test("issuance can commit before deferred provider delivery",()=>fixture(async({db,messages,service})=>{
  const issued=await service.issueForDelivery({purpose:"SIGN_IN",email:"active@example.test",now});
  assert.equal(messages.length,0);
  assert.equal((await db.authenticationChallenge.findUniqueOrThrow({where:{id:issued.challenge.id}})).status,"ACTIVE");
  const delivery=await issued.deliver();
  assert.equal(delivery.kind,"ACCEPTED");
  assert.equal(messages.length,1);
}));

test("issuance rejects unknown, disabled, and establishment-collision addresses before provider call",()=>fixture(async({messages,service})=>{
  await expectCode(service.issueAndSend({purpose:"SIGN_IN",email:"unknown@example.test",now}),"EMAIL_NOT_VERIFIED");
  await expectCode(service.issueAndSend({purpose:"SIGN_IN",email:"disabled@example.test",now}),"ACCOUNT_DISABLED");
  await expectCode(service.issueAndSend({purpose:"ACCOUNT_ESTABLISHMENT",email:"active@example.test",now}),"EMAIL_ALREADY_VERIFIED");
  assert.equal(messages.length,0);
}));

test("SIGN_IN fails closed when stored display and normalized addresses disagree",()=>fixture(async({db,messages,service})=>{
  await db.user.create({data:{id:"corrupt"}});
  await db.userEmail.create({data:{
    id:"corrupt-email",
    userId:"corrupt",
    displayEmail:"attacker@example.test",
    normalizedEmail:"victim@example.test",
    verifiedAt:now,
    isPrimary:true,
  }});

  await expectCode(
    service.issueAndSend({purpose:"SIGN_IN",email:"victim@example.test",now}),
    "CHALLENGE_ISSUANCE_FAILED"
  );
  assert.equal(messages.length,0);
}));

test("ACCOUNT_ESTABLISHMENT sends without creating User, UserEmail, Session, or invitation state",()=>fixture(async({db,messages,service})=>{
  const before={users:await db.user.count(),emails:await db.userEmail.count()};
  const result=await service.issueAndSend({purpose:"ACCOUNT_ESTABLISHMENT",email:" New@Example.test ",now});
  assert.equal(result.kind,"ACCEPTED");assert.equal(messages[0].recipientEmail,"New@Example.test");assert.equal(messages[0].purpose,"ACCOUNT_ESTABLISHMENT");
  assert.deepEqual({users:await db.user.count(),emails:await db.userEmail.count() },before);assert.equal(await db.session.count(),0);assert.equal(await db.invitationDeliveryAttempt.count(),0);
}));

test("ADMIN_BOOTSTRAP sends for unused or active-owner email without creating authority",()=>fixture(async({db,messages,service})=>{
  const before={users:await db.user.count(),emails:await db.userEmail.count(),memberships:await db.tournamentMembership.count(),sessions:await db.session.count()};
  await service.issueAndSend({purpose:"ADMIN_BOOTSTRAP",email:"bootstrap-new@example.test",now});
  await service.issueAndSend({purpose:"ADMIN_BOOTSTRAP",email:"active@example.test",now:new Date(now.getTime()+1)});
  assert.deepEqual(messages.map(message=>message.purpose),["ADMIN_BOOTSTRAP","ADMIN_BOOTSTRAP"]);
  assert.deepEqual({users:await db.user.count(),emails:await db.userEmail.count(),memberships:await db.tournamentMembership.count(),sessions:await db.session.count()},before);
  await expectCode(service.issueAndSend({purpose:"ADMIN_BOOTSTRAP",email:"disabled@example.test",now}),"ACCOUNT_DISABLED");
}));

test("user resend replaces the challenge and sends a new nonrecoverable OTP across purposes",()=>fixture(async({db,messages,service})=>{
  for(const [index,purpose] of (["SIGN_IN","ACCOUNT_ESTABLISHMENT","ADMIN_BOOTSTRAP"] as const).entries()){
    const email=purpose==="SIGN_IN"?"active@example.test":`new${index}@example.test`;
    const first=await service.issueAndSend({purpose,email,now});
    const second=await service.issueAndSend({purpose,email,now:new Date(now.getTime()+1)});
    const rows=await db.authenticationChallenge.findMany({where:{normalizedEmail:email},orderBy:{createdAt:"asc"}});
    assert.equal(rows.length,2);assert.equal(rows[0].status,"INVALIDATED");assert.equal(rows[0].invalidationReason,"REPLACED");assert.equal(rows[1].status,"ACTIVE");
    assert.notEqual(first.challenge.id,second.challenge.id);assert.notEqual(messages.at(-2)!.text,messages.at(-1)!.text);assert.notEqual(messages.at(-2)!.idempotencyKey,messages.at(-1)!.idempotencyKey);
  }
}));

test("ambiguous provider failure leaves the challenge active and exposes only bounded failure",()=>fixture(async({db,messages,service,setSender})=>{
  setSender({async sendOtp(message){messages.push(message);throw new Error(`Provider leaked ${message.text}`);}});
  const result=await service.issueAndSend({purpose:"SIGN_IN",email:"active@example.test",now});
  assert.deepEqual(result.delivery,{kind:"FAILED",providerName:"email-provider",failureCode:"EMAIL_SENDER_FAILED",failureMessage:"Authentication email sender failed."});
  assert.equal((await db.authenticationChallenge.findUniqueOrThrow({where:{id:result.challenge.id}})).status,"ACTIVE");assert.equal(await db.session.count(),0);
  // Check for the exact OTP that was sent: a generic OTP-shaped pattern also matches random
  // challenge UUID groups such as "5559-4574" and made this test flaky.
  const sentOtp=messages.at(-1)!.text.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/)![0];
  const serialized=JSON.stringify(result);
  assert.ok(!serialized.includes(sentOtp),"the sent OTP must not be exposed");
  assert.doesNotMatch(serialized,/Provider leaked/);
  await service.issueAndSend({purpose:"SIGN_IN",email:"active@example.test",now:new Date(now.getTime()+1)});
  assert.equal((await db.authenticationChallenge.findUniqueOrThrow({where:{id:result.challenge.id}})).status,"INVALIDATED");
}));
