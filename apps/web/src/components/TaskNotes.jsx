import { useState } from "react";
import { ChevronDown, FoldVertical, Info, SquareTerminal } from "lucide-react";
import { Markdown } from "./Markdown.jsx";
import { num, t } from "../i18n.js";
import { textDir } from "../dir.js";
import { failedCount, groupTitle, hasDetail, notesTitle, rowTitle } from "../task-notes.js";
import { clock, noteLine } from "../telegram.js";
import { OutputBox, ShellCommand } from "./ToolViews.jsx";

const Chevron = ({ open }) => <ChevronDown className={`size-3.5 shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`} />;

function State({ status }) {
  if (status === "failed") return <span className="shrink-0 text-bad">{t("ناموفق")}</span>;
  if (status === "stopped" || status === "killed") return <span className="shrink-0">{t("متوقف شد")}</span>;
  return null; // a task that ended well says nothing more
}

function TaskDetail({ task }) {
  return (
    <div className="space-y-2 px-3 pb-3 text-sm">
      <ShellCommand command={task.command} />
      {task.exitCode ? <p className={task.status === "failed" ? "text-bad" : "text-muted-foreground"}>{t("کد خروج {n}", { n: num(task.exitCode) })}</p> : null}
      {task.summary ? <p className="whitespace-pre-wrap break-words leading-6" dir="auto">{task.summary}</p> : null}
      {task.output != null ? <OutputBox title={task.cut ? t("پایان خروجی") : t("خروجی")} text={task.output} fromEnd /> : null}
    </div>
  );
}

function TaskRow({ task }) {
  const [open, setOpen] = useState(false);
  const detail = hasDetail(task);
  return (
    <li>
      <button type="button" disabled={!detail} onClick={() => setOpen(!open)} aria-expanded={detail ? open : undefined} className="flex min-h-10 w-full items-center gap-2 px-3 py-1.5 text-start text-sm text-muted-foreground transition-colors enabled:hover:bg-muted/50 enabled:hover:text-foreground">
        <span className="min-w-0 truncate" dir="auto" title={rowTitle(task)}>{rowTitle(task)}</span>
        <State status={task.status} />
        {detail ? <Chevron open={open} /> : null}
        <span className="ms-auto shrink-0 text-xs tabular-nums">{clock(task.at)}</span>
      </button>
      {open ? <TaskDetail task={task} /> : null}
    </li>
  );
}

// Background tasks that ended one after another (task-notes.js), folded like a group of steps (Work.jsx
// StepGroup): one line, then a list, then each task's command and output. A single task names itself in the line.
export function TaskNotes({ tasks }) {
  const [open, setOpen] = useState(false);
  const failed = failedCount(tasks);
  const only = tasks.length === 1 ? tasks[0] : null;
  const opens = !only || hasDetail(only);
  return (
    <div>
      <button type="button" disabled={!opens} onClick={() => setOpen(!open)} aria-expanded={opens ? open : undefined} className="g-worklog-head flex max-w-full items-center gap-2 rounded-lg py-1 pe-2 text-sm text-muted-foreground transition-colors enabled:hover:text-foreground">
        <SquareTerminal className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate" dir="auto">{only ? t("کار پس‌زمینه: {name}", { name: rowTitle(only) }) : groupTitle(tasks)}</span>
        {only ? <State status={only.status} /> : failed ? <span className="shrink-0 text-bad">{t("{n} ناموفق", { n: num(failed) })}</span> : null}
        {opens ? <Chevron open={open} /> : null}
      </button>
      {open && only && opens ? <div className="mt-1 rounded-xl border pt-3"><TaskDetail task={only} /></div> : null}
      {open && !only ? <ul className="mt-1 divide-y overflow-hidden rounded-xl border">{tasks.map((task, i) => <TaskRow key={`${task.id}-${i}`} task={task} />)}</ul> : null}
    </div>
  );
}

// Other one-line notes in a row (task-notes.js foldNotes): one quiet line, «۳ یادداشت سیستم», that opens to the
// notes themselves, each with its time; the newest says what happened last right in the line.
export function NoteGroup({ notes }) {
  const [open, setOpen] = useState(false);
  const last = notes[notes.length - 1];
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="g-worklog-head flex max-w-full items-center gap-2 rounded-lg py-1 pe-2 text-sm text-muted-foreground transition-colors hover:text-foreground">
        <Info className="size-3.5 shrink-0" />
        <span className="shrink-0">{notesTitle(notes)}</span>
        {!open ? <span className="min-w-0 truncate text-xs opacity-80" dir={textDir(noteLine(last))}>{noteLine(last)}</span> : null}
        <Chevron open={open} />
      </button>
      {open ? (
        <ul className="mt-1 divide-y overflow-hidden rounded-xl border">
          {notes.map((note, i) => (
            <li key={`${note.id}-${i}`} className="flex items-start gap-2 px-3 py-2 text-xs leading-5 text-muted-foreground">
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words" dir={textDir(noteLine(note))}>{noteLine(note)}</span>
              {note.at ? <span className="shrink-0 tabular-nums">{clock(note.at)}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// The summary's sections are written in English for the model (server compaction.mjs); the owner reads them in
// the UI's language.
const SECTIONS = [
  ["Primary request and intent", () => t("خواستهٔ اصلی")],
  ["Owner's messages", () => t("پیام‌های مالک")],
  ["Standing rules and decisions", () => t("قانون‌ها و تصمیم‌ها")],
  ["Work done", () => t("کارهای انجام‌شده")],
  ["Errors and fixes", () => t("خطاها و اصلاح‌ها")],
  ["Open tasks", () => t("کارهای باز")],
  ["Current step and next step", () => t("قدم فعلی و بعدی")],
];
const localSections = (text) => SECTIONS.reduce((out, [en, local]) => out.replace(new RegExp(`^(#{1,3})\\s*${en.replace(/'/g, "['’]")}\\s*$`, "gm"), (_, h) => `${h} ${local()}`), text);

// The note a compaction leaves (task-notes.js compactOf): one quiet line, «گفتگو خودکار فشرده شد · ۵۸۳ هزار توکن»,
// that opens to the summary the next turn starts from, drawn as markdown in a box of its own height.
export function CompactNote({ info }) {
  const [open, setOpen] = useState(false);
  const title = info.auto ? t("گفتگو خودکار فشرده شد") : t("گفتگو فشرده شد");
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="g-worklog-head flex max-w-full items-center gap-2 rounded-lg py-1 pe-2 text-sm text-muted-foreground transition-colors hover:text-foreground">
        <FoldVertical className="size-3.5 shrink-0" />
        <span className="shrink-0">{title}</span>
        {info.k ? <span className="min-w-0 truncate text-xs opacity-80">{t("نوبت قبل {n} هزار توکن", { n: num(info.k) })}</span> : null}
        <span className="shrink-0 text-xs opacity-80">{open ? t("بستن خلاصه") : t("دیدن خلاصه")}</span>
        <Chevron open={open} />
      </button>
      {open ? (
        <div className="mt-1 rounded-xl border px-4 py-3">
          <p className="mb-2 text-xs leading-5 text-muted-foreground" dir="auto">{info.head}</p>
          <div className="max-h-[60vh] overflow-y-auto text-sm [&_h1]:mt-3 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mt-3 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-2 [&_h3]:text-sm [&_h3]:font-semibold">
            <Markdown dir="auto">{localSections(info.summary)}</Markdown>
          </div>
        </div>
      ) : null}
    </div>
  );
}
