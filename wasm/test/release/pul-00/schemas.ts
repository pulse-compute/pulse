import { defineSchemaRegistry, schema } from '@pulse-compute/pulse/schema'

export interface Part {
  key: string
  scope: string
  rows: { id: string, title: string, summary: string }[]
}
export interface Ref { key: string, digest: string }
export interface Manifest { id: string, parts: Ref[] }
export interface Publication { expected: string, manifest: Manifest }
export interface Head { generation: string, wire: string }
export interface Pressure { count: number }
export interface Values { items: number[] }

export default defineSchemaRegistry({
  schemas: {
    'proof.Part': schema<Part>(),
    'proof.Ref': schema<Ref>(),
    'proof.Manifest': schema<Manifest>(),
    'proof.Publication': schema<Publication>(),
    'proof.Head': schema<Head>(),
    'proof.Pressure': schema<Pressure>(),
    'proof.Values': schema<Values>(),
  },
})
