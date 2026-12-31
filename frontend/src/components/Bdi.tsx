import { contain } from './isolate';

/** A person's text beside ours. A `<bdi>` alone lets a stray isolate closer out. */
export function Bdi({ children }: { children: string }) {
  return <bdi>{contain(children)}</bdi>;
}
