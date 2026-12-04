export interface ListedObject {
  key: string;
  size: number;
}

export function planMirror(source: ListedObject[], destination: ListedObject[]): ListedObject[] {
  const sizes = new Map(destination.map(({ key, size }) => [key, size]));
  return source.filter(({ key, size }) => sizes.get(key) !== size);
}
