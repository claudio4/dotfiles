import type { Task, TaskStatusListener } from "./task";

/**
 * Adjusts a profile once its options are final, that is after `-P` options
 * from the command line have been applied. Tasks' options are set here when
 * they depend on a profile option, since a profile module runs before the
 * command line is read.
 */
export type ProfileConfigurer<O> = (options: O, profile: Profile<O>) => void | Promise<void>;

export interface ProfileConfig<O> {
  name: string;
  description?: string;
  /** Default options. `-P key=value` overrides them; keys not listed here are rejected. */
  options?: O;
  configure?: ProfileConfigurer<O>;
}

export class Profile<O = undefined> {
  readonly name: string;
  readonly description?: string;
  // the task that will be run by the profile indexded by their id
  tasks: Map<string, Task>;
  options?: O;
  private readonly configurers: ProfileConfigurer<O>[] = [];

  constructor(config: ProfileConfig<O>) {
    this.name = config.name;
    this.description = config.description;
    this.tasks = new Map();
    this.options = config.options;
    if (config.configure) this.configurers.push(config.configure);
  }

  /**
   * Adds a step to run once the options are final (see {@link ProfileConfigurer}).
   * Steps run in the order they were added, a cloned profile's after its parent's.
   * @returns iteslf to allow chaining
   */
  configure(fn: ProfileConfigurer<O>): this {
    this.configurers.push(fn);
    return this;
  }

  /** Runs the configure steps with the current options. */
  async applyOptions(): Promise<void> {
    for (const fn of this.configurers) {
      await fn(this.options as O, this);
    }
  }

  /**
   * Adds one or more tasks to the Profile.
   * @param task The task to add.
   * @returns iteslf to allow chaining
   */
  addTask(...task: Task[]): this {
    for (const t of task) {
      this.tasks.set(t.id, t);
    }
    return this;
  }

  /**
   * Adds a listener to all tasks in the Profile.
   * @returns iteslf to allow chaining
   */
  addTaskStatusListener(listener: TaskStatusListener): this {
    for (const task of this.tasks.values()) {
      task.addStatusListener(listener);
    }
    return this;
  }

  /**
   * Registers all tasks in the Profile.
   * @returns iteslf to allow chaining
   */
  register(): this {
    for (const task of this.tasks.values()) {
      task.register();
    }
    return this;
  }

  /**
   * Creates a copy of this Profile with all registered tasks.
   * Can optionally override the name, description, or options, and add a
   * configure step that runs after this profile's. Given options replace this
   * profile's, so include any of its options the copy should keep.
   * @param config Optional config overrides
   * @returns A new Profile instance
   */
  clone<C = O>(config?: Partial<ProfileConfig<C>>): Profile<C> {
    const cloned = new Profile<C>({
      name: config?.name ?? this.name,
      description: config?.description ?? this.description,
      options:
        config?.options !== undefined ? config.options : this.options ? ({ ...this.options } as C) : undefined,
    });
    for (const [id, task] of this.tasks) {
      cloned.tasks.set(id, task);
    }
    // This profile's steps get the copy's options, which keep this profile's
    // when the copy is made as documented above.
    cloned.configurers.push(...(this.configurers as unknown as ProfileConfigurer<C>[]));
    if (config?.configure) cloned.configurers.push(config.configure);
    return cloned;
  }

  /**
   * Removes a task from the Profile.
   * @param id the task id
   * @returns iteslf to allow chaining
   */
  removeTask(id: string): this {
    this.tasks.delete(id);
    return this;
  }
}
