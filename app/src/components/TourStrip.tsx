import { CircleAlert, CircleCheck, CircleDashed, GraduationCap, LoaderCircle, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { showCheckCard } from "../ide/checkWish";
import { openDoc } from "../ide/docs";
import { samplesOf, type TourLesson } from "../learning/ideLessons";
import { needsFirst, PROJECT_NEEDS, type StepState } from "../learning/tourFacts";
import { countLesson, lessonAfter, tour, useTour, type LessonCount, type Tour } from "../learning/tourStore";
import { Button, IconButton, Popover } from "../ui";
import "./tour-strip.css";

/** A text of a lesson: the names between two stars are drawn bold, as they stand on screen. */
export function Marked({ text }: { text: string }): ReactNode {
  return text.split("**").map((part, index) => index % 2 ? <b key={index}>{part}</b> : part);
}

/** What one could answer to the question of a lesson: only for a person who asks for it. The question stays in sight, to compare. */
export function LessonAnswer({ text }: { text: string }) {
  const [shown, setShown] = useState(false);
  return <div className="tour-answer">{shown && <p><Marked text={text} /></p>}
    <Button aria-expanded={shown} onClick={() => setShown(!shown)}>{shown ? "Hide the answer" : "Show the answer"}</Button></div>;
}

const steps = (count: number) => `${count} ${count === 1 ? "step" : "steps"}`;
/** What became of a lesson, in words: "5 of 7 steps done, 2 skipped". */
export function lessonWords(count: LessonCount): string {
  const done = count.seen + count.said;
  if (count.left === count.total) return `${steps(count.total)}, not started`;
  return `${done} of ${steps(count.total)} done${count.skipped ? `, ${count.skipped} skipped` : ""}`;
}

/** The line about the current step, and the sign in front of it. The words say it alone; the sign and its colour only repeat them. */
function stateWords(state: StepState, confirm: boolean): { tone: "done" | "open" | "wait" | "stop"; text: string } {
  switch (state.is) {
    case "waiting": return { tone: "wait", text: "The window is still starting." };
    case "done": return { tone: "done", text: state.how === "now" ? "Done." : state.how === "already" ? "Already so here." : "Done before." };
    case "going": return { tone: "wait", text: "The run is going. You can go on working." };
    case "failed": return { tone: "stop", text: "The run failed." };
    case "silent": return { tone: "stop", text: "The run ended, but the test did not say whether it passed. This does not count." };
    case "project": return { tone: "stop", text: `This step needs ${PROJECT_NEEDS[state.need].words}.` };
    case "offline": return { tone: "stop", text: "The service does not answer. Read the bar at the bottom." };
    case "checking": return { tone: "wait", text: "Checking the tools…" };
    case "tools": return { tone: "stop", text: "This step needs the chip tools. They are not ready here." };
    case "browser": return { tone: "stop", text: "This works only in the installed app." };
    case "open": return { tone: "open", text: confirm ? "The window cannot see this. Tell it when you are done." : "Not done yet." };
  }
}
const SIGN = { done: CircleCheck, open: CircleDashed, wait: LoaderCircle, stop: CircleAlert };

/** The first sample of a lesson that New project offers in this version. */
export const offeredSample = (lesson: TourLesson) => samplesOf(lesson).find(sample => sample.offered);

/**
 * The current step of "Learn the IDE", below the work. It is part of the window and not a layer over it: nothing is covered, nothing
 * waits for it, and it never takes the focus by itself. The window says when a step was done; the person always decides when to go on.
 *
 * A lesson whose work is done inside a dialog draws the strip there (`inside`), and the one of the window steps aside meanwhile.
 */
export function TourStrip({ inside, from = tour }: { inside?: "microfabrication"; from?: Tour }) {
  const { record, lesson, step, state, facts, problem } = useTour(from);
  const section = useRef<HTMLElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  /** A button of the strip was just pressed: if it is gone now, the focus goes to the main button and not to nowhere. */
  const pressed = useRef(false);
  /** Where the person was before they came into the strip: closing it brings them back. */
  const outside = useRef<HTMLElement | null>(null);

  const hosted = Boolean(lesson?.inside && facts?.dialogs.includes(lesson.inside));
  const shown = record.open && lesson !== null && (inside ? lesson.inside === inside : !hosted);

  useLayoutEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    if (section.current && !section.current.contains(document.activeElement)) primary.current?.focus();
  });
  useEffect(() => {
    if (!shown) return;
    const note = (event: FocusEvent) => { if (event.target instanceof HTMLElement && !section.current?.contains(event.target)) outside.current = event.target; };
    document.addEventListener("focusin", note);
    return () => document.removeEventListener("focusin", note);
  }, [shown]);
  // "Go to the current lesson step": after the search box that ran it has closed and given the focus back.
  const asked = from.focusAsked(), answered = useRef(asked);
  useEffect(() => {
    if (!shown || asked === answered.current) return;
    answered.current = asked;
    const timer = window.setTimeout(() => section.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [shown, asked]);

  if (!shown) return null;
  const press = (work: () => void) => () => { pressed.current = true; work(); };
  const close = () => { const back = outside.current; from.close(); if (back?.isConnected) back.focus(); };
  const allLessons = () => from.execute("help.learn");
  const done = state.is === "done";
  const last = lesson.steps.at(-1) === step;
  const confirm = step !== null && !step.done;
  const sayIt = confirm && state.is === "open";
  const now = step ? stateWords(state, confirm) : null;
  const Sign = SIGN[now?.tone ?? "done"];
  const next = lessonAfter(lesson);
  const count = countLesson(lesson, record);
  const sample = offeredSample(lesson);
  const first = state.is === "project" ? needsFirst(state.need, facts) : null;
  const forward = step
    ? { label: sayIt ? "I did this" : done ? last ? "Finish lesson" : "Continue" : "Skip step", run: () => from.pass(sayIt ? "said" : undefined) }
    : next ? { label: "Next lesson", run: () => from.start(next.id) } : { label: "All lessons", run: allLessons };

  /** While the step is open the button that helps with it is the main one; skipping is only the way past it. */
  const skips = forward.label === "Skip step", helps = skips ? "primary" : undefined;

  return <section ref={section} tabIndex={-1} className="tour-strip" aria-label="Current lesson">
    <div className="tour-where"><GraduationCap size={16} aria-hidden="true" /><b>{lesson.title}</b>
      <span>{step ? `Step ${lesson.steps.indexOf(step) + 1} of ${lesson.steps.length}` : "End of this lesson"}</span></div>
    {/* One live line. Not atomic: a new step is read whole, a step that was just done only says "Done". */}
    <div role="status" aria-atomic="false" className="tour-now">
      <p className="tour-say">{step ? <Marked text={step.say} /> : `${lessonWords(count)}.`}</p>
      {/* The notes share the line of the state: a row of their own would move the whole window. */}
      <div className="tour-line">
        {now && <p className="tour-state" data-tone={now.tone}><Sign size={14} aria-hidden="true" className={now.tone === "wait" ? "tour-wait" : undefined} />{now.text}</p>}
        {step && first ? <p className="tour-note"><Marked text={first} /></p> : step && state.is === "project" && sample && <p className="tour-note">A sample that fits: {sample.name}.</p>}
        {!step && <p className="tour-note">This is guided practice, not a scored pass.</p>}
        {problem && <p className="tour-note">{problem}</p>}
      </div>
    </div>
    <div className="tour-actions">
      {step ? <>
        <Popover key={`about-${step.id}`} label="About this step" trigger="About this step" className="tour-link" onDocs={step.page ? () => openDoc(step.page!) : undefined}><Marked text={step.more} /></Popover>
        <Popover key={`stuck-${step.id}`} label="If it does not work" trigger="If it does not work" className="tour-link" onDocs={step.page ? () => openDoc(step.page!) : undefined}><Marked text={step.stuck} /></Popover>
        {/* Inside a dialog these would open something behind it. */}
        {!inside && state.is === "project" && !first && <Button variant={helps} onClick={() => from.execute(sample ? "file.examples" : "file.new-project")}>{sample ? "Examples" : "New project"}</Button>}
        {!inside && state.is === "tools" && <Button variant={helps} onClick={() => from.execute("tools.readiness")}>Set up tools</Button>}
        {!inside && step.go && state.is !== "project" && state.is !== "tools" && state.is !== "browser" && <Button variant={helps} onClick={() => { if (step.card) showCheckCard(step.card); from.execute(step.go!); }}>Show me</Button>}
        {lesson.steps[0] !== step && <Button variant="ghost" onClick={press(from.back)}>Go back</Button>}
        {sayIt && <Button variant="ghost" onClick={press(() => from.pass())}>Skip step</Button>}
      </> : <>
        <Popover panel label="One question before you go on" trigger="One question" className="tour-link" onDocs={() => openDoc("learning")}><div className="tour-question"><p>{lesson.question}</p><LessonAnswer text={lesson.answer} /></div></Popover>
        <Button variant="ghost" onClick={press(from.back)}>Go back</Button>
      </>}
      <Button ref={primary} variant={skips ? "ghost" : "primary"} className="tour-forward" onClick={press(forward.run)}>{forward.label}</Button>
      {!inside && forward.label !== "All lessons" && <Button variant="ghost" onClick={allLessons}>All lessons</Button>}
      <IconButton label="Close the lesson" icon={<X size={16} aria-hidden="true" />} variant="ghost" onClick={close} />
    </div>
  </section>;
}
