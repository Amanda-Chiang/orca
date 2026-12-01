"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type Match = { id: string; name: string | null; email: string | null; joined: string };

/** The Logs tab's user filter: matches name or email as you type; picking one filters by its id. */
export function UserSearch({ base, current }: { base: string; current: { id: string; label: string } | null }) {
  const router = useRouter();
  const hrefFor = (id: string | null) => (id ? `${base}${base.includes("?") ? "&" : "?"}user=${id}` : base);
  const [q, setQ] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  useEffect(() => {
    if (!q.trim()) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/admin/users?q=${encodeURIComponent(q)}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : { users: [] }))
        .then((b: { users: Match[] }) => setMatches(b.users))
        .catch(() => undefined);
    }, 200);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);
  return (
    <div data-part="log-user-search" className="relative flex items-center gap-[8px]">
      {current ? (
        <button type="button" data-part="log-user-clear" className="rounded-[10px] border-2 border-alice-deep bg-alice px-[10px] py-[4px] text-[14px]" onClick={() => router.push(hrefFor(null))}>
          {current.label} ×
        </button>
      ) : (
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="User: name or email" aria-label="Search users by name or email" className="w-[260px] rounded-[10px] border-2 border-alice-deep bg-parchment px-[10px] py-[4px] text-[14px]" />
      )}
      {!current && q.trim() && matches.length > 0 && (
        <ul className="absolute left-0 top-[36px] z-10 w-[360px] rounded-[12px] border-2 border-alice-deep bg-parchment">
          {matches.map((m) => (
            <li key={m.id}>
              <button type="button" data-part="log-user-match" className="w-full px-[10px] py-[6px] text-left text-[14px] hover:bg-alice" onClick={() => router.push(hrefFor(m.id))}>
                {m.name ?? "—"} · {m.email ?? "—"} · joined {m.joined.slice(0, 10)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
