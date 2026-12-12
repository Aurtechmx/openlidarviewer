export interface ReferenceComparison { readonly ok: boolean; readonly max?: number; readonly reason?: string }
export const REFERENCE_TOLERANCES: Readonly<Record<string, { readonly value?: number; readonly period?: number; readonly coordinate?: number; readonly domain?: readonly number[] }>>;
export const EXPECTED_REFERENCES: Readonly<Record<string, { readonly tool: string; readonly output: string }>>;
export function compareAsciiGrids(expected: string, actual: string, tol: { readonly value: number; readonly period?: number; readonly domain?: readonly number[] }): ReferenceComparison;
export function compareContours(expected: string, actual: string, tol: { readonly coordinate: number }): ReferenceComparison;
export function compareReference(name: string, expected: string, actual: string): ReferenceComparison;
