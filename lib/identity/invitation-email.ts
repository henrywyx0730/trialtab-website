export type InvitationEmailMessage = {
  recipientEmail: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
};

export type InvitationEmailSendResult =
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

export interface InvitationEmailSender {
  sendInvitation(
    message: InvitationEmailMessage
  ): Promise<InvitationEmailSendResult>;
}
