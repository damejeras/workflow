import { waiting } from "../storage/team"
import type { Store } from "../storage/store"
import { progress, state } from "../objectives/objective"

export function overview(store: Store) {
  return {
    objectives: store.list().map((o) => ({
      id: o.id,
      waiter: waiting(store, o),
      name: o.name,
      repository: o.repository,
      title: o.title,
      revision: o.revision,
      state: state(o),
      progress: progress(o),
      attention: o.intervention,
    })),
    hold: store.hold(),
    accounts: store.accounts(),
    cleanup: store.db.query("SELECT name,repository,error FROM cleanup WHERE error IS NOT NULL").all(),
  }
}
