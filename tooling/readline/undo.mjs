// GNU Readline 8.2, undo.c: undo groups and revert-line.
// Store editor snapshots instead of C's linked list of inverse operations.
export const UNDO = String.raw`
    const rl_add_undo = (kind = "edit") => {
      this.undo ||= [];
      if (kind === "insert" && this.lastCommand === "insert" && this.insertGroup < 20) {
        this.insertGroup++;
        return;
      }
      this.undo.push({buffer: this.buffer, point: this.cursor});
      this.insertGroup = 1;
    };
    const rl_do_undo = () => {
      const prev = this.undo?.pop();
      if (!prev) return false;
      replaceLine(prev.buffer);
      moveTo(prev.point);
      return true;
    };
    const rl_revert_line = () => {
      while (rl_do_undo()) {}
    };
    const rl_undo_command = count => {
      for (let i = 0; i < Math.max(count, 1); i++) if (!rl_do_undo()) { echo("\x07"); break; }
    };
`;
