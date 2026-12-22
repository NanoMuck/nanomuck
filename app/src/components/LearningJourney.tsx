import { useState } from "react";
import { GROUPS, LESSONS, lessonOf, samplesOf } from "../learning/ideLessons";
import { needsFirst, PROJECT_NEEDS } from "../learning/tourFacts";
import { countLesson, tour, useTour, type Tour } from "../learning/tourStore";
import { ExternalLink } from "./ExternalLink";
import { LessonAnswer, lessonWords, Marked, offeredSample } from "./TourStrip";

const ENDED = { seen: "done", said: "done", skipped: "skipped" } as const;

/**
 * The list of "Learn the IDE". Here a person chooses a lesson and can read it whole; the steps themselves are done in the window, with
 * the strip below the work (TourStrip). Starting a lesson therefore gives the place of this list back (`onStart`).
 */
export function LearningJourney({ onStart, from = tour }: { onStart?: () => void; from?: Tour }) {
  const { record, facts, problem } = useTour(from);
  const [chosen, setChosen] = useState(record.lesson ?? LESSONS[0].id);
  const lesson = lessonOf(chosen) ?? LESSONS[0];
  const count = countLesson(lesson, record);
  const going = record.lesson === lesson.id && record.step !== null && count.left > 0 && count.left < count.total;
  const start = () => { from.start(lesson.id); onStart?.(); };
  const again = () => { from.again(lesson.id); onStart?.(); };
  // A lesson whose first step makes the project needs none to begin with.
  const makesOne = lesson.steps[0].done === "projectChanged" || lesson.steps[0].done === "otherNode";
  const missing = lesson.need && !makesOne && facts && (facts.project === null || !PROJECT_NEEDS[lesson.need].met(facts)) ? PROJECT_NEEDS[lesson.need].words : null;
  const sample = offeredSample(lesson);
  const first = missing && lesson.need ? needsFirst(lesson.need, facts) : null;
  const tools = lesson.steps.filter(step => step.tools && step.tools !== "desktop").length;
  return <article className="learn-main learn-journey" aria-label="Learn the IDE">
    <h2>Learn the IDE</h2>
    <p>{LESSONS.length} short lessons about this window. You do each step in the window itself; nothing starts by itself.</p>
    {problem && <p className="learn-warning">{problem}</p>}
    <nav className="tour-groups" aria-label="Lessons about the IDE">{GROUPS.map(group => <div key={group}>
      <h3>{group}</h3>
      <div className="learn-stations">{LESSONS.filter(item => item.group === group).map(item =>
        <button type="button" key={item.id} aria-current={item === lesson ? "step" : undefined} onClick={() => setChosen(item.id)}>
          <span>{item.title}</span><small>{lessonWords(countLesson(item, record))}</small></button>)}</div>
    </div>)}</nav>
    <section aria-label="Chosen lesson" className="learn-mission">
      <small>Lesson {LESSONS.indexOf(lesson) + 1} of {LESSONS.length} · guided practice, not a scored pass</small>
      <h3>{lesson.title}</h3><p>{lesson.about}</p>
      {missing && <p role="note">Needs {missing}.{first ? <> <Marked text={first} /></> : sample ? ` ${sample.name} fits: create it first${lesson.need === "runs" ? ", then run it" : ""}.` : ""}</p>}
      <button type="button" onClick={start}>{going ? "Continue this lesson" : "Start this lesson"}</button>{" "}
      {missing && !first && <><button type="button" onClick={() => { onStart?.(); from.execute(sample ? "file.examples" : "file.new-project"); }}>{sample ? "Examples" : "New project"}</button>{" "}</>}
      {count.left < count.total && <button type="button" onClick={again}>Start again from step 1</button>}
      <h4>Do · the steps</h4>
      <ol>{lesson.steps.map(step => { const end = record.steps[step.id]?.state; return <li key={step.id}><Marked text={step.say} />{end && <small> · {ENDED[end]}</small>}</li>; })}</ol>
      {tools > 0 && <p>{tools} of these steps {tools === 1 ? "needs" : "need"} the chip tools{facts?.runtime === false ? ", which are not ready on this PC" : ""}. You can skip them.</p>}
      {samplesOf(lesson).length > 0 && <><h4>Samples that fit</h4>
        <ul className="tour-samples">{samplesOf(lesson).map(item => <li key={item.id}>{item.name}</li>)}</ul></>}
      <h4>Read · understand the idea</h4><p>{lesson.concept}</p>
      <nav aria-label="Mission references">{lesson.references.map(reference => <p key={reference.url}><ExternalLink {...reference} arrow /></p>)}</nav>
      <p className="learn-warning"><b>Know the boundary:</b> {lesson.caution}</p>
      <h4>Explain · before moving on</h4><p>{lesson.question}</p><LessonAnswer key={lesson.id} text={lesson.answer} />
    </section>
  </article>;
}
