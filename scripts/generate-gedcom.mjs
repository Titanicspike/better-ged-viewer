// Generates synthetic GEDCOM test data for KinGraph:
//   public/samples/sample-50.ged    (~50 people, 1+ cousin marriage)
//   public/samples/sample-5000.ged  (~5,000 people, several cousin marriages)
//
// Cousin marriages are deliberately included so pedigree collapse is testable.
// Deterministic (seeded RNG). Run: npm run gen:data

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'samples');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MALE_NAMES = ['John', 'William', 'James', 'George', 'Thomas', 'Henry', 'Charles', 'Joseph', 'Edward', 'Samuel', 'Robert', 'Daniel', 'Francis', 'Peter', 'Richard', 'Walter', 'Arthur', 'Frederick', 'Albert', 'Isaac', 'Jacob', 'Nathaniel', 'Oliver', 'Simon', 'Hugh', 'Philip', 'Matthias', 'Abraham', 'Elias', 'Reuben'];
const FEMALE_NAMES = ['Mary', 'Elizabeth', 'Sarah', 'Anne', 'Margaret', 'Catherine', 'Jane', 'Alice', 'Hannah', 'Martha', 'Emma', 'Charlotte', 'Susannah', 'Rachel', 'Rebecca', 'Eleanor', 'Frances', 'Harriet', 'Lucy', 'Abigail', 'Esther', 'Ruth', 'Clara', 'Louisa', 'Matilda', 'Agnes', 'Dorothy', 'Phoebe', 'Naomi', 'Miriam'];
const SURNAMES = ['Ashworth', 'Barlow', 'Caldwell', 'Danvers', 'Ellery', 'Fairbank', 'Garfield', 'Hathaway', 'Ingram', 'Jessop', 'Kirkwood', 'Lockhart', 'Mercer', 'Nightingale', 'Ormsby', 'Pemberton', 'Quill', 'Ramsay', 'Sotheby', 'Thackeray', 'Underhill', 'Vane', 'Whitfield', 'Yardley', 'Aldous', 'Bexley', 'Crowther', 'Dunmore', 'Eastgate', 'Fenwick', 'Goodwin', 'Harrow', 'Iverson', 'Kempton', 'Langley', 'Marwood', 'Norcross', 'Ordway', 'Pickering', 'Rutledge', 'Severn', 'Tilbury', 'Unsworth', 'Vickery', 'Wolcott', 'Yeats', 'Blackwood', 'Chilton', 'Draycott', 'Elphinstone'];
const PLACES = ['Ashford, Kent', 'Beverley, Yorkshire', 'Carlisle, Cumberland', 'Dorchester, Dorset', 'Ely, Cambridgeshire', 'Frome, Somerset', 'Guildford, Surrey', 'Hexham, Northumberland', 'Ilminster, Somerset', 'Kendal, Westmorland', 'Ludlow, Shropshire', 'Malton, Yorkshire', 'Norwich, Norfolk', 'Oakham, Rutland', 'Penrith, Cumberland'];

function generate({ seed, founderCouples, target, cousinRate, maxGen }) {
  const rnd = mulberry32(seed);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const rint = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

  const people = [];
  const families = [];

  const newPerson = (sex, gen, birth, surname, father = null, mother = null) => {
    const p = {
      id: people.length + 1,
      sex,
      gen,
      birth,
      death: birth + (rnd() < 0.08 ? rint(0, 15) : rint(40, 88)),
      given: sex === 'M' ? pick(MALE_NAMES) : pick(FEMALE_NAMES),
      surname,
      father,
      mother,
      famc: null,
      fams: [],
      place: pick(PLACES),
    };
    people.push(p);
    return p;
  };

  const newFamily = (husb, wife, year) => {
    const f = { id: families.length + 1, husb: husb.id, wife: wife.id, children: [], year };
    families.push(f);
    husb.fams.push(f.id);
    wife.fams.push(f.id);
    return f;
  };

  const byId = (id) => people[id - 1];

  const ancestorsWithin = (p, depth) => {
    const out = new Set();
    let frontier = [p];
    for (let d = 0; d < depth; d++) {
      const next = [];
      for (const cur of frontier) {
        for (const parentId of [cur.father, cur.mother]) {
          if (parentId && !out.has(parentId)) {
            out.add(parentId);
            next.push(byId(parentId));
          }
        }
      }
      frontier = next;
    }
    return out;
  };

  const related = (a, b, depth) => {
    const aa = ancestorsWithin(a, depth);
    for (const x of ancestorsWithin(b, depth)) if (aa.has(x)) return true;
    return false;
  };

  // cousins (share an ancestor within `depth`) but not siblings
  const areCousins = (a, b, depth) => {
    if (a.father && (a.father === b.father || a.mother === b.mother)) return false;
    return related(a, b, depth);
  };

  // founders
  let couples = [];
  for (let i = 0; i < founderCouples; i++) {
    const birth = rint(1690, 1715);
    const h = newPerson('M', 0, birth, pick(SURNAMES));
    const w = newPerson('F', 0, birth + rint(-4, 6), pick(SURNAMES));
    couples.push(newFamily(h, w, birth + rint(22, 30)));
  }

  let cousinMarriages = 0;

  for (let gen = 1; gen <= maxGen && people.length < target; gen++) {
    // children of the previous generation's couples
    const kids = [];
    for (const fam of couples) {
      if (people.length >= target * 1.05) break;
      const mother = byId(fam.wife);
      const father = byId(fam.husb);
      const n = pick([0, 1, 2, 2, 3, 3, 3, 4, 4, 5, 5, 6]);
      for (let i = 0; i < n && people.length < target * 1.05; i++) {
        const sex = rnd() < 0.5 ? 'M' : 'F';
        const birth = Math.max(fam.year + 1, mother.birth + rint(20, 24) + i * rint(2, 4));
        const child = newPerson(sex, gen, birth, father.surname, father.id, mother.id);
        child.famc = fam.id;
        fam.children.push(child.id);
        kids.push(child);
      }
    }

    // marry them off
    const males = kids.filter((k) => k.sex === 'M' && rnd() < 0.82);
    const females = new Set(kids.filter((k) => k.sex === 'F' && rnd() < 0.82));
    const nextCouples = [];

    for (const m of males) {
      let bride = null;
      // deliberate cousin marriage
      if (rnd() < cousinRate) {
        for (const f of females) {
          if (Math.abs(f.birth - m.birth) < 12 && areCousins(m, f, 3)) {
            bride = f;
            cousinMarriages++;
            break;
          }
        }
      }
      // otherwise an unrelated bride from the pool
      if (!bride) {
        for (const f of females) {
          if (Math.abs(f.birth - m.birth) < 12 && !related(m, f, 3)) {
            bride = f;
            break;
          }
        }
      }
      if (bride) {
        females.delete(bride);
      } else if (rnd() < 0.75 && people.length < target) {
        // an in-marrying spouse — give most of them their own family of origin
        // (2 generations) so spouse-expansion has something to reveal
        bride = newPerson('F', m.gen, m.birth + rint(-6, 4), pick(SURNAMES));
        if (rnd() < 0.7 && people.length + 6 < target * 1.05) {
          buildOriginStub(bride);
        }
      } else {
        continue;
      }
      nextCouples.push(newFamily(m, bride, Math.max(m.birth, bride.birth) + rint(20, 28)));
    }

    // marry remaining daughters to in-marrying grooms so lines don't die out
    for (const f of females) {
      if (people.length >= target) break;
      if (rnd() < 0.6) {
        const groom = newPerson('M', f.gen, f.birth + rint(-4, 6), pick(SURNAMES));
        if (rnd() < 0.7 && people.length + 6 < target * 1.05) buildOriginStub(groom);
        nextCouples.push(newFamily(groom, f, Math.max(groom.birth, f.birth) + rint(20, 28)));
      }
    }
    couples = nextCouples;
  }

  function buildOriginStub(person) {
    const gen = person.gen;
    const f = newPerson('M', gen - 1, person.birth - rint(22, 30), person.surname);
    const mo = newPerson('F', gen - 1, person.birth - rint(20, 28), pick(SURNAMES));
    const fam = newFamily(f, mo, person.birth - rint(1, 3));
    fam.children.push(person.id);
    person.father = f.id;
    person.mother = mo.id;
    person.famc = fam.id;
    // a sibling or two
    const sibs = rint(1, 2);
    for (let i = 0; i < sibs; i++) {
      const s = newPerson(rnd() < 0.5 ? 'M' : 'F', gen, person.birth + rint(1, 6), f.surname, f.id, mo.id);
      s.famc = fam.id;
      fam.children.push(s.id);
    }
    // grandparents on the father's side
    if (rnd() < 0.6) {
      const gf = newPerson('M', gen - 2, f.birth - rint(22, 30), f.surname);
      const gm = newPerson('F', gen - 2, f.birth - rint(20, 28), pick(SURNAMES));
      const gfam = newFamily(gf, gm, f.birth - rint(1, 3));
      gfam.children.push(f.id);
      f.father = gf.id;
      f.mother = gm.id;
      f.famc = gfam.id;
    }
    return fam;
  }

  return { people, families, cousinMarriages };
}

function toGedcom({ people, families }) {
  const lines = [
    '0 HEAD',
    '1 SOUR KinGraph-Generator',
    '1 GEDC',
    '2 VERS 5.5.1',
    '2 FORM LINEAGE-LINKED',
    '1 CHAR UTF-8',
  ];
  for (const p of people) {
    lines.push(`0 @I${p.id}@ INDI`);
    lines.push(`1 NAME ${p.given} /${p.surname}/`);
    lines.push(`1 SEX ${p.sex}`);
    lines.push('1 BIRT', `2 DATE ${p.birth}`, `2 PLAC ${p.place}`);
    if (p.death < 1930) lines.push('1 DEAT', `2 DATE ${p.death}`);
    if (p.famc) lines.push(`1 FAMC @F${p.famc}@`);
    for (const f of p.fams) lines.push(`1 FAMS @F${f}@`);
  }
  for (const f of families) {
    lines.push(`0 @F${f.id}@ FAM`);
    lines.push(`1 HUSB @I${f.husb}@`);
    lines.push(`1 WIFE @I${f.wife}@`);
    for (const c of f.children) lines.push(`1 CHIL @I${c}@`);
    lines.push('1 MARR', `2 DATE ${f.year}`);
  }
  lines.push('0 TRLR');
  return lines.join('\r\n') + '\r\n';
}

mkdirSync(OUT_DIR, { recursive: true });

const small = generate({ seed: 1234, founderCouples: 3, target: 50, cousinRate: 0.5, maxGen: 4 });
writeFileSync(join(OUT_DIR, 'sample-50.ged'), toGedcom(small));
console.log(`sample-50.ged:   ${small.people.length} people, ${small.families.length} families, ${small.cousinMarriages} cousin marriage(s)`);

const large = generate({ seed: 987654, founderCouples: 42, target: 5000, cousinRate: 0.08, maxGen: 9 });
writeFileSync(join(OUT_DIR, 'sample-5000.ged'), toGedcom(large));
console.log(`sample-5000.ged: ${large.people.length} people, ${large.families.length} families, ${large.cousinMarriages} cousin marriage(s)`);

if (small.cousinMarriages === 0 || large.cousinMarriages < 3) {
  console.warn('WARNING: expected more cousin marriages — tweak seeds/rates.');
  process.exitCode = 1;
}
