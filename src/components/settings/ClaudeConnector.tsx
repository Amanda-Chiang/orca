"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { LINK_NAME_MAX, parseLinkName } from "@/lib/connector/link-name";
import { ConnectionTile, SetupDialog } from "./ConnectionTile";

interface Link {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const field = "h-[36px] w-full rounded-[12px] border-2 border-alice-deep bg-parchment px-[10px] text-[14px] font-semibold text-prussian outline-none focus:border-wisteria";

/**
 * Settings → AI connector: the student's named links, each a secret URL their AI (Claude or ChatGPT)
 * calls while they study in a chat (`/api/connector`; spec 2026-11-30-connector-links-design.md). A
 * link's URL is shown once, in the pop-up that makes it; the list shows names, scrolls inside the tile,
 * and each link is renamed or disconnected on its own.
 */
export function ClaudeConnectorCard() {
  const [links, setLinks] = useState<Link[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [making, setMaking] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const res = await fetch("/api/connector", { cache: "no-store" });
      if (!live) return;
      if (!res.ok) return setProblem("Couldn't read your links.");
      setLinks(((await res.json()) as { links: Link[] }).links);
    })();
    return () => {
      live = false;
    };
  }, []);

  const count = links?.length ?? 0;
  return (
    <>
      <ConnectionTile
        id="connector"
        title="AI connector"
        info="Works with Claude and ChatGPT. Study in the chat you already use; it knows what each exam covers and what you're weak on, and every answer it grades goes on your record here. Make one link per app, so each can be disconnected on its own."
        data-part="claude-connector"
        status={
          <div className="flex flex-col gap-[8px]">
            <span data-part="connector-status">{links === null ? "…" : count === 0 ? "Not connected." : `${count} ${count === 1 ? "link" : "links"}`}</span>
            {count > 0 && (
              <ul className="flex max-h-[128px] flex-col gap-[6px] overflow-y-auto overscroll-contain pr-[4px]" data-part="connector-links">
                {links!.map((link) => (
                  <LinkRow
                    key={link.id}
                    link={link}
                    onRenamed={(renamed) => setLinks((all) => all?.map((l) => (l.id === renamed.id ? renamed : l)) ?? null)}
                    onDisconnected={() => setLinks((all) => all?.filter((l) => l.id !== link.id) ?? null)}
                  />
                ))}
              </ul>
            )}
          </div>
        }
        actions={
          <Button size="sm" onClick={() => setMaking(true)} disabled={links === null} data-part="connector-create">
            New link
          </Button>
        }
        problem={problem}
      />
      <NewLinkDialog open={making} onClose={() => setMaking(false)} onMade={(link) => setLinks((all) => [link, ...(all ?? [])])} />
    </>
  );
}

/** One link: its name and when it was last used; Rename edits the name in place, Disconnect asks first in a pop-up. */
function LinkRow({ link, onRenamed, onDisconnected }: { link: Link; onRenamed: (link: Link) => void; onDisconnected: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(link.name);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const rename = async () => {
    const parsed = parseLinkName(draft);
    if ("error" in parsed) return setProblem(parsed.error);
    if (parsed.name === link.name) return setEditing(false);
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/connector/${link.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: parsed.name }) });
      const body = (await res.json().catch(() => ({}))) as { link?: Link; error?: string };
      if (!res.ok || !body.link) return setProblem(body.error ?? "Couldn't rename it.");
      onRenamed(body.link);
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/connector/${link.id}`, { method: "DELETE" });
      // Already gone (another tab disconnected it): drop it here too.
      if (res.ok || res.status === 404) {
        setConfirming(false);
        return onDisconnected();
      }
      setProblem("Couldn't disconnect it.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-[6px] rounded-[12px] bg-alice px-[10px] py-[6px]" data-part="connector-link" data-id={link.id}>
      {editing ? (
        <form
          className="flex items-center gap-[6px]"
          onSubmit={(e) => {
            e.preventDefault();
            void rename();
          }}
        >
          <input
            className={field}
            value={draft}
            maxLength={LINK_NAME_MAX}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setEditing(false);
                setDraft(link.name);
                setProblem(null);
              }
            }}
            aria-label="Link name"
            autoFocus
            data-part="connector-rename-field"
          />
          <Button size="xs" type="submit" disabled={busy} data-part="connector-rename-save">
            Save
          </Button>
        </form>
      ) : (
        <div className="flex min-w-0 items-center gap-[8px]">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[14px] font-bold text-prussian" data-part="connector-link-name">{link.name}</span>
            <span className="text-[12px] font-medium text-wisteria-deep">{link.lastUsedAt ? `Last used ${new Date(link.lastUsedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : "Not used yet"}</span>
          </div>
          <Button size="xs" variant="ghost" onClick={() => { setDraft(link.name); setEditing(true); }} disabled={busy} data-part="connector-rename">
            Rename
          </Button>
          <Button size="xs" variant="ghost" onClick={() => { setProblem(null); setConfirming(true); }} disabled={busy} data-part="connector-revoke">
            Disconnect
          </Button>
        </div>
      )}
      {/* Disconnect asks in a pop-up, so the row and the tile don't grow. */}
      <SetupDialog open={confirming} title={`Disconnect ${link.name}?`} onClose={() => !busy && setConfirming(false)} data-part="connector-revoke-confirm">
        <p className="text-[14px] font-medium text-prussian">It stops working at once. The AI using it will need a new link.</p>
        <div className="flex items-center gap-[10px]">
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy} data-part="connector-revoke-cancel">
            Keep it
          </Button>
          <Button size="sm" variant="danger" onClick={() => void disconnect()} disabled={busy} data-part="connector-revoke-yes">
            Yes, disconnect
          </Button>
        </div>
        {problem && <span role="alert" className="text-[13px] font-semibold text-bad-text">{problem}</span>}
      </SetupDialog>
      {problem && !confirming && <span role="alert" className="text-[12px] font-semibold text-bad-text">{problem}</span>}
    </li>
  );
}

/** Name a new link, then show its URL once with where to paste it. */
function NewLinkDialog({ open, onClose, onMade }: { open: boolean; onClose: () => void; onMade: (link: Link) => void }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const close = () => {
    onClose();
    setName("");
    setUrl(null);
    setCopied(false);
    setProblem(null);
  };

  const create = async () => {
    const parsed = parseLinkName(name);
    if ("error" in parsed) return setProblem(parsed.error);
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch("/api/connector", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: parsed.name }) });
      const body = (await res.json().catch(() => ({}))) as { link?: Link; url?: string; error?: string };
      if (!res.ok || !body.link || !body.url) return setProblem(body.error ?? "Couldn't make a link.");
      setUrl(body.url);
      onMade(body.link);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setProblem("Select the link and copy it by hand.");
    }
  };

  return (
    <SetupDialog open={open} title={url ? `Your link: ${name.trim()}` : "New AI connector link"} onClose={close} data-part="connector-new-link">
      {url === null ? (
        <form
          className="flex flex-col gap-[10px]"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <label className="flex flex-col gap-[4px] text-[12px] font-semibold text-wisteria-deep">
            Name
            <input className={field} value={name} maxLength={LINK_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="e.g. Claude or ChatGPT" autoFocus data-part="connector-name" />
          </label>
          <div>
            <Button size="sm" type="submit" disabled={busy} data-part="connector-name-create">
              Create
            </Button>
          </div>
        </form>
      ) : (
        <>
          <p className="text-[13px] font-semibold text-prussian">Shown once. Paste it as the connector URL, no sign-in:</p>
          <ul className="flex flex-col gap-[2px] text-[13px] font-medium text-prussian" data-part="connector-steps">
            <li><b>Claude:</b> Settings → Connectors → Add custom connector.</li>
            <li><b>ChatGPT</b> (web only): chatgpt.com/plugins → + → Add custom MCP server. Name it Orca, paste it under Connection, choose No authentication, tick the warning, then Create as a plugin and install it. In a chat, type @ and pick Orca.</li>
          </ul>
          <code className="break-all rounded-[12px] border-2 border-alice-deep bg-alice px-[12px] py-[8px] text-[12px] text-prussian" data-part="connector-url">{url}</code>
          <div className="flex items-center gap-[10px]">
            <Button size="sm" variant="secondary" onClick={() => void copy()}>{copied ? "Copied" : "Copy link"}</Button>
            <span className="text-[13px] font-medium text-wisteria-deep">Anyone with this link can read and change your study record. Keep it to yourself.</span>
          </div>
        </>
      )}
      {problem && <span role="alert" className="text-[13px] font-semibold text-bad-text">{problem}</span>}
    </SetupDialog>
  );
}
