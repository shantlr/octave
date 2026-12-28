import claudeLogo from "./claude.svg";
import codexLogo from "./codex.svg";

const logos: Partial<Record<string, string>> = { "claude-code": claudeLogo, codex: codexLogo };

export const hasLogo = (id: string) => id in logos;

/** Nothing for an agent without a logo. Leave `name` empty where the name is already beside it. */
export function AgentLogo({ id, name, size }: { id: string; name: string; size: number }) {
  const logo = logos[id];
  return logo && <img className="agent-logo" src={logo} width={size} height={size} alt={name} draggable={false} />;
}
