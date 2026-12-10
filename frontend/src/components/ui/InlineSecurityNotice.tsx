import { Link } from "react-router-dom";
import { INLINE_NOTICE, INLINE_NOTICE_LINK, SECURITY_PATH } from "@/config/security";

/** One line of microcopy beside a confirm button. It informs; it never blocks the flow. */
export function InlineSecurityNotice() {
  return (
    <p className="text-center" style={{ margin: "8px 0 0", fontSize: 12, lineHeight: 1.45, color: "var(--text-3)" }}>
      {INLINE_NOTICE}{" "}
      <Link to={SECURITY_PATH} className="link-quiet" style={{ fontWeight: 600, textDecoration: "underline", textUnderlineOffset: 2 }}>
        {INLINE_NOTICE_LINK}
      </Link>
    </p>
  );
}
