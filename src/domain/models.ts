export type Unit = { id: string; title: string; subtitle: string; lessons: string[]; updatedAt?: string };
export type Book = { id: string; title: string; author: string; level: string; progress: number; units: Unit[]; updatedAt?: string };
