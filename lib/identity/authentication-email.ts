import type { AuthenticationChallengePurpose } from "./authentication-challenge";

export type AuthenticationEmailMessage = {
  recipientEmail: string;
  purpose: AuthenticationChallengePurpose;
  challengeId: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
};

export type AuthenticationEmailSendResult =
  | {
      kind: "ACCEPTED";
      providerName: string;
      providerMessageId: string | null;
    }
  | {
      kind: "FAILED";
      providerName: string;
      failureCode: string;
      failureMessage: string;
    };

export interface AuthenticationEmailSender {
  sendOtp(
    message: AuthenticationEmailMessage
  ): Promise<AuthenticationEmailSendResult>;
}
