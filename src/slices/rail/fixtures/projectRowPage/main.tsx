// The page `projectRowLayout.test.ts` drives: the real Projects panel, styled by Quay's own
// stylesheet, at the module panel's width, listing projects whose folders can't be used beside one
// that can. Its handlers do nothing.

import ReactDOM from "react-dom/client";
import { ProjectsPanel } from "../../ProjectsPanel.tsx";
import { PANEL_WIDTH } from "../../../shell/ModulePanel.tsx";
import type { Project } from "../../../workspace/types.ts";
import "./page.css";

export interface ProjectRowPage {
  /** Draws the panel listing `projects`, `width` pixels wide, as the module panel draws it. */
  mount: (projects: Project[], width?: number) => void;
}

const noop = () => {};
const root = ReactDOM.createRoot(document.getElementById("root")!);

const page: ProjectRowPage = {
  mount: (projects, width = PANEL_WIDTH) =>
    root.render(
      <aside style={{ width, height: 600 }} className="shrink-0 h-full min-h-0 flex flex-col bg-[#0d1117] border-r border-[#30363d]">
        <div className="flex-1 min-h-0 flex flex-col">
          <ProjectsPanel
            projects={projects}
            activeProject=""
            terminals={[]}
            activeTerminalId={null}
            bridgePort={0}
            onSelectTerminal={noop}
            onCloseTerminal={noop}
            onNewTerminal={noop}
            onSelectProject={noop}
            onAddProject={noop}
            onRemoveProject={async () => false}
            onOpenNewWorktree={noop}
            onOpenSettings={noop}
            onOpenInVsCode={noop}
          />
        </div>
      </aside>
    ),
};
(window as unknown as { __projectRowPage: ProjectRowPage }).__projectRowPage = page;
