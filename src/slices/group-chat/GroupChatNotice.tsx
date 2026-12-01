// The shell's one-line Group chat notice, such as the one for closing a running room's tab. The live
// region is always there, so a screen reader announces the notice when it arrives.

export const GroupChatNotice = ({ text }: { text: string | null }) => (
  <p
    role="status"
    className={
      text
        ? "fixed bottom-10 left-1/2 z-50 -translate-x-1/2 rounded-md border border-[#30363d] bg-[#161b22] px-3 py-2 text-xs text-[#c9d1d9] shadow-lg"
        : "sr-only"
    }
  >
    {text ?? ""}
  </p>
);
