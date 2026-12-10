import { FolderOpen, Globe, Plus, X } from "lucide-react";
import type { Draft } from "../shared/draft";
import type { Folder } from "../shared/shell";
import { Button, IconButton, Switch } from "./ui/controls";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./components/ui/select";
import { Badge, Notice } from "./ui/feedback";

export type PickedFolder = Folder & Draft["folders"][number];

export function AccessStep({
  folders,
  fullAccess,
  picking,
  pick,
  update,
  toggle,
}: {
  folders: PickedFolder[];
  fullAccess: boolean;
  picking: boolean;
  pick(): void;
  update(folders: PickedFolder[]): void;
  toggle(enabled: boolean): void;
}) {
  return (
    <div className="stack">
      <div className="row spread">
        <strong>Workspace folders</strong>
        <Button
          variant="ghost"
          size="sm"
          disabled={picking || folders.length >= 32}
          onClick={pick}
        >
          <Plus />
          Add folder
        </Button>
      </div>
      <ul className="folders" aria-label="Workspace folders">
        <li className="folder row">
          <FolderOpen aria-hidden="true" />
          <div className="detail">
            <strong>Agent home</strong>
            <p className="caption muted">
              Managed by AgentOS when execution is available
            </p>
          </div>
          <Badge>Read &amp; write</Badge>
        </li>
        {folders.map((folder) => (
          <li className="folder row" key={folder.id}>
            <FolderOpen aria-hidden="true" />
            <span className="detail mono">{folder.path}</span>
            <Select
              value={folder.mode}
              onValueChange={(value) =>
                update(
                  folders.map((entry) =>
                    entry.id === folder.id
                      ? { ...entry, mode: value === "write" ? "write" : "read" }
                      : entry,
                  ),
                )
              }
            >
              <SelectTrigger aria-label={`Permission for ${folder.path}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="read">Read only</SelectItem>
                <SelectItem value="write">Read &amp; write</SelectItem>
              </SelectContent>
            </Select>
            <IconButton
              aria-label={`Remove ${folder.path}`}
              icon={<X />}
              onClick={() =>
                update(folders.filter(({ id }) => id !== folder.id))
              }
            />
          </li>
        ))}
      </ul>
      <div className="access-box stack">
        <div className="row spread">
          <div>
            <strong id="full-label">Full access</strong>
            <p className="small muted">
              {fullAccess
                ? "On · Access follows your macOS login, with protections."
                : "Off · Access is limited to the folders above."}
            </p>
          </div>
          <Switch
            aria-labelledby="full-label"
            aria-describedby="full-detail"
            checked={fullAccess}
            onCheckedChange={toggle}
          />
        </div>
        <p id="full-detail" className="small muted">
          Full access broadens file access to what your macOS login can normally
          reach. App data, other accounts’ credentials, control services and
          writes to protected locations stay blocked. Git metadata stays
          read-only. No extra tools or privileges are granted.
        </p>
      </div>
      <Notice icon={<Globe />}>
        <strong>Web access is always on.</strong> Full access does not change
        it.
      </Notice>
    </div>
  );
}
