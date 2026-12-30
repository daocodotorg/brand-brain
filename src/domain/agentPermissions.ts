import { z } from 'zod'

const brandId = z.string().min(1).max(128)
const modules = z.array(z.string().min(1).max(128)).max(100)
const name = z.string().trim().min(1).max(80)
const version = z.string().min(1).max(32000)

export const brandGrant = z.strictObject({
  brandId: brandId.trim(),
  access: z.enum(['book', 'proposals', 'brain']),
})
export const brandGrantList = z.array(brandGrant).max(99)
export type BrandGrant = z.infer<typeof brandGrant>

export const agentPermissions = z.strictObject({
  brandId,
  update: z
    .strictObject({
      version,
      grant: z.strictObject({
        name,
        proposals: z.boolean(),
        independent: z.boolean(),
        briefs: z.boolean(),
        outcomes: z.boolean(),
        media: z.boolean(),
        reporter: z.boolean(),
        modules,
        additionalBrand: brandGrant.optional(),
        additionalBrands: brandGrantList.optional(),
      }),
    })
    .optional(),
})

export const serverPermissions = z.strictObject({
  brandId,
  update: z
    .strictObject({
      version,
      grant: z.strictObject({ name, brandIds: z.array(brandId).min(1).max(100), modules }),
    })
    .optional(),
})

export type ScopedGrant = NonNullable<z.infer<typeof agentPermissions>['update']>['grant']
export type ServerGrant = NonNullable<z.infer<typeof serverPermissions>['update']>['grant']
export type PermissionState = {
  version: string
  brandId: string
  modules: string[]
} & (
  | { scoped: true; grant: ScopedGrant; oauth: boolean; pairing: boolean }
  | { scoped: false; grant: ServerGrant }
)
