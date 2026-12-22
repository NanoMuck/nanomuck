import { FolderOpen } from "lucide-react";
import { runLines } from "../ide/closing";
import { folderOf, type RecentProject } from "../ide/lastProject";
import { isRun, sameFolder, type RunningWork } from "../ide/runningWork";
import { When } from "./When";
import "./recent-projects.css";

const parent = (path: string) => path.replace(/[\\/]+[^\\/]*$/, "");

/** The start page's list of the projects that were open last: one click opens one. What still runs in a project is its second line. */
export function RecentProjects({ list, work, busy, onOpen }: { list: readonly RecentProject[]; work: readonly RunningWork[]; busy: boolean; onOpen: (project: RecentProject) => void }) {
  if (!list.length) return null;
  return <section className="recent-projects" aria-label="Recent projects"><h2>Recent projects</h2><ul>{list.map(item => {
    const run = work.find(one => isRun(one) && sameFolder(one.projectRoot, parent(item.path)));
    return <li key={item.path}><button type="button" title={item.path} disabled={busy} onClick={() => onOpen(item)}><FolderOpen size={16} aria-hidden="true" /><span><b>{item.name}</b><small>{folderOf(item.path)}{item.at && <> · <When value={item.at} /></>}</small>
      {run && <small className="recent-running">● {runLines([run])[0]}</small>}</span></button></li>;
  })}</ul></section>;
}
