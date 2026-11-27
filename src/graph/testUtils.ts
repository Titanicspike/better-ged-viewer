import type { Family, Graph, Person } from '../types';

/**
 * Build a graph from a compact spec: families as [id, [partners], [children]].
 * Persons are created implicitly.
 */
export function makeGraph(fams: [string, string[], string[]][]): Graph {
  const persons = new Map<string, Person>();
  const families = new Map<string, Family>();

  const ensure = (id: string): Person => {
    let p = persons.get(id);
    if (!p) {
      p = {
        id,
        name: id,
        given: id,
        surname: '',
        sex: 'U',
        facts: [],
        citations: [],
        childOfFamilies: [],
        spouseOfFamilies: [],
      };
      persons.set(id, p);
    }
    return p;
  };

  for (const [fid, partners, children] of fams) {
    families.set(fid, { id: fid, partners: [...partners], children: [...children] });
    for (const pid of partners) ensure(pid).spouseOfFamilies.push(fid);
    for (const cid of children) ensure(cid).childOfFamilies.push(fid);
  }
  return { persons, families, sources: new Map(), notes: new Map() };
}
