export type OperationNoticeValue = Readonly<{
  kind: "SUCCESS" | "ERROR";
  text: string;
  target: string;
}>;

export default function OperationNotice({
  notice,
}: Readonly<{ notice: OperationNoticeValue }>) {
  return (
    <p
      role={notice.kind === "ERROR" ? "alert" : "status"}
      aria-live={notice.kind === "ERROR" ? "assertive" : "polite"}
      className={`border-l-4 px-3 py-2 text-sm leading-5 ${
        notice.kind === "SUCCESS"
          ? "border-[#0727bd] bg-blue-50 text-[#0727bd]"
          : "border-red-700 bg-red-50 text-red-900"
      }`}
    >
      {notice.text}
    </p>
  );
}
