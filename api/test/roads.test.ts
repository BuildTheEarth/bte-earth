import assert from 'node:assert/strict';
import test from 'node:test';
import {packNames, packPlaces, packRoads} from '../src/roads.ts';

/** A map tile with one layer of lines, written by hand. */
function tile(layer: string, features: {tags: Record<string, string>; line: [number, number][]}[]): Uint8Array {
  const varint = (n: number): number[] => n < 128 ? [n] : [n & 127 | 128, ...varint(n >>> 7)];
  const field = (id: number, bytes: number[]) => [id << 3 | 2, ...varint(bytes.length), ...bytes], text = (s: string) => [...Buffer.from(s)];
  const keys: string[] = [], values: string[] = [], zigzag = (n: number) => varint(n << 1 ^ n >> 31), index = (list: string[], s: string) => (list.includes(s) || list.push(s), list.indexOf(s));
  const body = features.flatMap(({tags, line}) => {
    let [x, y] = [0, 0];
    const move = ([a, b]: [number, number]) => { const out = [...zigzag(a - x), ...zigzag(b - y)]; [x, y] = [a, b]; return out; };
    return field(2, [...field(2, Object.entries(tags).flatMap(([k, v]) => [...varint(index(keys, k)), ...varint(index(values, v))])), 3 << 3, line.length > 1 ? 2 : 1,
      ...field(4, [1 << 3 | 1, ...move(line[0]), ...line.length > 1 ? [...varint(line.length - 1 << 3 | 2), ...line.slice(1).flatMap(move)] : []])]);
  });
  return Uint8Array.from(field(3, [...field(1, text(layer)), ...body, ...keys.flatMap(k => field(3, text(k))), ...values.flatMap(v => field(4, field(1, text(v)))), 5 << 3, ...varint(4096), 15 << 3, 2]));
}
const read = (data: Uint8Array) => JSON.parse(Buffer.from(data).toString());

test('roads keep their kind and shape', () => {
  assert.deepEqual(read(packRoads(tile('transportation', [
    {tags: {class: 'primary'}, line: [[-50, 10], [100, 10], [100, 300]]},
    {tags: {class: 'motorway', brunnel: 'tunnel'}, line: [[0, 0], [50, 50]]},
    {tags: {class: 'path', brunnel: 'tunnel'}, line: [[0, 0], [50, 50]]},
    {tags: {class: 'motorway_construction'}, line: [[0, 0], [50, 50]]},
  ]))), [[2, -50, 10, 150, 0, 0, 290], [16, 0, 0, 50, 50]]);
});

test('names end at the edge, and big roads also have a number', () => {
  assert.deepEqual(read(packNames(tile('transportation_name', [
    {tags: {class: 'trunk', name: 'Rue de la Loi', ref: 'N3;E40'}, line: [[-50, 10], [100, 10]]},
    {tags: {class: 'minor', name: 'Kerkstraat', ref: '12'}, line: [[0, 0], [50, 50]]},
  ]))), [['Rue de la Loi', 1, 0, 0, 10, 100, 0], ['N3', 1, 1, 0, 10, 100, 0], ['Kerkstraat', 5, 0, 0, 0, 50, 50]]);
  assert.deepEqual(read(packNames(new Uint8Array())), []);
});

test('places come once, the important ones first, with their English name', () => {
  assert.deepEqual(read(packPlaces(tile('place', [
    {tags: {class: 'village', name: 'Laarne', rank: '12'}, line: [[10, 20]]},
    {tags: {class: 'city', name: 'Gent', name_en: 'Ghent', rank: '8'}, line: [[30, 40]]},
    {tags: {class: 'town', name: 'Next door', rank: '1'}, line: [[-5, 40]]},
    {tags: {class: 'continent', name: 'Europe', rank: '1'}, line: [[5, 40]]},
  ]))), [['Ghent', 2, 8, 30, 40], ['Laarne', 4, 12, 10, 20]]);
});
