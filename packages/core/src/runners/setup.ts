import type { SetupReply, SetupRequest } from "@octave/contracts";
import type { SshCommands } from "./ssh.ts";

interface Login {
  session: string;
  timer: NodeJS.Timeout;
  process?: ReturnType<SshCommands["login"]>;
  output: string;
  ended: boolean;
}

// Private provider PTYs never enter the workspace event stream, terminal history
// or runner journals. Only the view that started a login can drain its output.
export class RunnerSetup {
  readonly #sessions = new Map<string, Login>();

  #close(key: string) {
    const login = this.#sessions.get(key);
    if (!login) return;
    this.#sessions.delete(key);
    clearTimeout(login.timer);
    login.output = "";
    if (!login.ended) login.process?.kill();
  }

  close() {
    for (const key of this.#sessions.keys()) this.#close(key);
  }

  async handle(request: SetupRequest, client: SshCommands | undefined): Promise<SetupReply> {
    const { id, agent, session, action } = request;
    const key = agent + ":" + id;
    const current = this.#sessions.get(key);
    if (!client) {
      this.#close(key);
      return { state: "offline" };
    }
    if (agent !== "system" && (action === "check" || action === "install")) {
      return { state: await client.setup(agent, action === "install") };
    }
    if (agent === "system" ? action !== "install" : action !== "login") {
      if (!current || current.session !== session) return { state: "closed" };
      if (action === "close" || current.ended) {
        this.#close(key);
        return { state: "closed" };
      }
      current.timer.refresh();
      if (action === "input") {
        if (current.process?.stdin.writable) current.process.stdin.write(request.input ?? "");
        return { state: "terminal" };
      }
      const output = current.output;
      current.output = "";
      return { state: "terminal", output };
    }
    if (current) return { state: current.session === session ? "terminal" : "check-failed" };
    const login: Login = {
      session, output: "", ended: false,
      timer: setTimeout(() => this.#close(key), 60000),
    };
    this.#sessions.set(key, login);
    try {
      let child: Login["process"];
      if (agent === "system") {
        child = await client.installRequirements(request.packages ?? [], () => this.#sessions.get(key) === login);
        if (!child) {
          if (this.#sessions.get(key) === login) this.#close(key);
          return { state: "closed" };
        }
      } else {
        // A prior browser approval may have succeeded while SSH was unavailable.
        const state = await client.setup(agent);
        if (this.#sessions.get(key) !== login) return { state: "closed" };
        if (state !== "signed-out") {
          this.#close(key);
          return { state };
        }
        child = client.login(agent);
      }
      login.process = child;
      const end = () => { login.ended = true; };
      child.once("error", end);
      child.once("close", end);
      child.stdin.once("error", () => child.kill());
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        if (this.#sessions.get(key) === login) login.output = (login.output + chunk).slice(-65536);
      });
      child.stderr.resume();
      return { state: "terminal" };
    } catch (error) {
      if (this.#sessions.get(key) === login) this.#close(key);
      throw error;
    }
  }
}
