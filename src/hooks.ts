export interface Integration {
  objective: { id: number; title: string; summary: string }
  primary: string
  previous: string
  commit: string
}

interface Hooks {
  integrated(event: Integration): void | Promise<void>
}

export function defineHooks(hooks: Hooks): Hooks {
  return hooks
}
