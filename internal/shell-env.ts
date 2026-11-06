import { getTask, TaskStatus } from "./task";

/**
 * Environment that the shell config templates (bash, zsh, fish) set up for
 * tools installed by other tasks. A field is set only when its task is part
 * of the profile.
 */
export interface ShellEnv {
  homebrew?: string;
  goPath?: string;
  cargoHome?: string;
  rustupHome?: string;
}

async function registeredOptions(taskId: string): Promise<Record<string, any> | undefined> {
  const task = await getTask(taskId);
  if (!task || task.getInfo().status === TaskStatus.Unregistered) return undefined;
  return task.options;
}

export async function getShellEnv(): Promise<ShellEnv> {
  const [homebrew, go, rust] = await Promise.all([
    registeredOptions("homebrew"),
    registeredOptions("go"),
    registeredOptions("rust"),
  ]);

  const env: ShellEnv = {};
  if (homebrew) env.homebrew = homebrew.homebrewPath;
  // Go and Rust used to configure only ~/.profile, which most shells here
  // never read, so the shells get the same settings directly.
  if (go?.addToDotProfile) env.goPath = go.goPath;
  if (rust?.addToDotProfile) {
    env.cargoHome = rust.cargoHome;
    env.rustupHome = rust.rustupHome;
  }
  return env;
}
