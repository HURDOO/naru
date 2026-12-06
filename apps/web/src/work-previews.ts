import type { WorkPreviewView } from "./api";

export const PREVIEW_STATE_LABELS: Readonly<Record<WorkPreviewView["state"], string>> = {
  running: "켜짐",
  starting: "켜는 중",
  "not-answering": "응답 없음",
  ended: "꺼짐 · 곧 다시 띄움",
  failing: "실행 실패",
  off: "끔",
};

/** The drafts picked to look at (AP-D078): one shows large, two side by side, a third drops the first. */
export function pickDraft(picked: readonly string[], id: string): string[] {
  if (picked.includes(id)) return picked.filter((item) => item !== id);
  return [...picked, id].slice(-2);
}

/** The short form of a commit, as git shows it. */
export function shortCommit(commit: string | null): string {
  return commit === null ? "git 밖" : commit.slice(0, 7);
}

/** Whether the work place moved on since the preview was started (AP-D073). */
export function previewBehind(preview: WorkPreviewView): boolean {
  return (
    preview.commit !== null &&
    preview.currentCommit !== null &&
    preview.commit !== preview.currentCommit
  );
}

/** What the person should know about a preview beyond its state, or null. */
export function previewNote(preview: WorkPreviewView): string | null {
  switch (preview.state) {
    case "not-answering":
      return "서버는 떠 있는데 주소가 응답하지 않습니다. 서버 로그를 보거나 다시 띄우세요.";
    case "failing":
      return `띄우자마자 ${
        preview.exitCode === null ? "" : `종료 코드 ${preview.exitCode}로 `
      }끝나기를 되풀이해서 다시 띄우지 않고 기다립니다. 서버 로그에 마지막 출력이 있습니다.`;
    case "ended":
      return "서버가 끝났습니다. 맡긴 일이 열려 있어 Naru가 곧 같은 명령으로 다시 띄웁니다.";
    case "off":
      return "끈 미리보기입니다. 켜면 같은 주소로 다시 뜹니다.";
    default:
      return previewBehind(preview)
        ? `띄운 뒤 작업 자리의 커밋이 바뀌었습니다(지금 ${shortCommit(preview.currentCommit)}). 다시 띄우면 지금 것을 봅니다.`
        : null;
  }
}
