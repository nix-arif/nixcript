import { relations, sql } from "drizzle-orm";
import {
  pgTable,
  text,
  timestamp,
  boolean,
  index,
  uniqueIndex,
  integer,
  numeric,
  date,
  json,
  bigint,
  primaryKey,
  type AnyPgColumn,
  customType,
} from "drizzle-orm/pg-core";

// A person's account name, shown in lowercase everywhere in the app (the owner's choice). Only reading changes: the
// name is stored as typed, so removing this brings the original capitals back. A plain text column in the database.
const displayName = customType<{ data: string; driverData: string }>({
  dataType: () => "text",
  fromDriver: (v) => (typeof v === "string" ? v.toLowerCase() : v),
});

/* =========================
   USER
========================= */
export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: displayName("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),

  role: text("role"),
  banned: boolean("banned").default(false),
  banReason: text("ban_reason"),
  banExpires: timestamp("ban_expires"),
});

export type User = typeof user.$inferSelect;

/* =========================
   SESSION
========================= */
export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),

    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),

    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    // where it signed in from ("Kuala Lumpur, Malaysia"), from Vercel's geo headers; empty before this was kept and off Vercel
    location: text("location"),

    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    impersonatedBy: text("impersonated_by"),

    activeOrganizationId: text("active_organization_id"),
    activeTeamId: text("active_team_id"),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),

    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),

    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),

    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),

    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),

    scope: text("scope"),
    password: text("password"),

    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

/* =========================
   VERIFICATION (Better Auth)
========================= */
export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),

    expiresAt: timestamp("expires_at").notNull(),

    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

/* =========================
   DEPARTMENT
========================= */
export const department = pgTable(
  "department",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    isDefault: boolean("is_default").default(false).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("department_organizationId_idx").on(table.organizationId),
    uniqueIndex("department_org_name_unique").on(table.organizationId, table.name),
  ],
);

/* =========================
   ORGANIZATION
========================= */
export const organization = pgTable(
  "organization",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    logo: text("logo"),

    createdAt: timestamp("created_at").notNull(),
    metadata: text("metadata"),
  },
  (table) => [
    uniqueIndex("organization_slug_uidx").on(table.slug),
    uniqueIndex("organization_name_uidx").on(table.name),
  ],
);

/* =========================
   ORGANIZATION ROLE
========================= */
export const organizationRole = pgTable("organization_role", {
  id: text("id").primaryKey(),

  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  role: text("role").notNull(),
  // Better Auth JSON permission (stringified)
  permission: text("permission").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
});

/* =========================
   MEMBER
========================= */
export const member = pgTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // "owner" | "stakeholder" | "member"
    // "member" means the user has dept assignments in member_department
    role: text("role").default("member").notNull(),
    departmentId: text("department_id"), // kept for compat; member_department is authoritative
    // Actual employment start date — set by HR (leave:manage) on the Leave
    // Balances page, never self-editable. Drives leave entitlement service-
    // years and join-year proration; falls back to createdAt when unset.
    hireDate: date("hire_date"),
    // Resignation tendered date — set by HR alongside profile.employmentStatus
    // ("resigned"). Paired with leaveBlockedOnNotice below to control whether
    // this specific member can still apply for leave types flagged
    // blockedDuringNotice (normally Annual Leave) during their notice period.
    // Case-by-case per member rather than a blanket policy, since notice-
    // period leave handling is commonly negotiated per resignation.
    noticeDate: date("notice_date"),
    leaveBlockedOnNotice: boolean("leave_blocked_on_notice").notNull().default(true),
    createdAt: timestamp("created_at").notNull(),
    // Soft-delete: set when member is removed, null when active
    deletedAt: timestamp("deleted_at"),
    deletedBy: text("deleted_by").references(() => user.id),
  },
  (table) => [
    index("member_organizationId_idx").on(table.organizationId),
    index("member_userId_idx").on(table.userId),
  ],
);

export const invitation = pgTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    // Better Auth role on the member record ("owner" | "stakeholder" | "member")
    role: text("role"),
    // The initial department assigned on invite
    departmentId: text("department_id"),
    // The role within that department ("manager" | "member")
    departmentRole: text("department_role"),
    status: text("status").default("pending").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    teamId: text("team_id"),
  },
  (table) => [
    index("invitation_organizationId_idx").on(table.organizationId),
    index("invitation_email_idx").on(table.email),
  ],
);

/* =========================
   MEMBER DEPARTMENT
   Junction: one member can belong to many departments,
   each with its own role ("manager" | "member").
========================= */
export const memberDepartment = pgTable(
  "member_department",
  {
    id: text("id").primaryKey(),
    memberId: text("member_id")
      .notNull()
      .references(() => member.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    departmentId: text("department_id")
      .notNull()
      .references(() => department.id, { onDelete: "cascade" }),
    role: text("role").default("member").notNull(), // "manager" | "member"
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("member_department_unique").on(table.memberId, table.departmentId),
    index("member_department_memberId_idx").on(table.memberId),
    index("member_department_orgId_idx").on(table.organizationId),
  ],
);

// A member-invite request from anyone other than the owner. Nothing is sent
// yet — no Better Auth invitation row exists, no email goes out — until the
// owner approves it (approvePendingInvitation in server/member-approvals.ts),
// at which point the real invitation is created for the first time. This is
// deliberately a separate table rather than a status on `invitation` itself:
// `invitation` is Better Auth's own table (its accept-invitation flow creates
// the member the moment the row exists), so staging the request anywhere
// inside it would mean the invite could be accepted before anyone approved it.
export const pendingInvitation = pgTable(
  "pending_invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull(), // "manager" | "member" | "stakeholder" (UI role)
    departmentId: text("department_id").references(() => department.id, { onDelete: "set null" }),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("PENDING"), // PENDING | APPROVED | REJECTED
    reviewedBy: text("reviewed_by").references(() => user.id),
    reviewedAt: timestamp("reviewed_at"),
    reviewComment: text("review_comment"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("pending_invitation_org_idx").on(table.organizationId),
    index("pending_invitation_status_idx").on(table.status, table.organizationId),
  ],
);

// A request to add an EXISTING member to a department (with a dept role)
// from anyone other than the owner. Same reasoning as pendingInvitation:
// grantDepartmentPermissions() only runs once the owner approves, so the
// member gains nothing from the request itself.
export const pendingDepartmentAssignment = pgTable(
  "pending_department_assignment",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => member.id, { onDelete: "cascade" }),
    departmentId: text("department_id")
      .notNull()
      .references(() => department.id, { onDelete: "cascade" }),
    departmentRole: text("department_role").notNull(), // "manager" | "member"
    requestedBy: text("requested_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("PENDING"), // PENDING | APPROVED | REJECTED
    reviewedBy: text("reviewed_by").references(() => user.id),
    reviewedAt: timestamp("reviewed_at"),
    reviewComment: text("review_comment"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("pending_dept_assignment_org_idx").on(table.organizationId),
    index("pending_dept_assignment_status_idx").on(table.status, table.organizationId),
  ],
);

/* =========================
   TEAM
========================= */
export const team = pgTable(
  "team",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, {
        onDelete: "cascade",
      }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("team_organizationId_idx").on(table.organizationId)],
);

/* =========================
   TEAM MEMBER
========================= */
export const teamMember = pgTable(
  "team_member",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("team_member_teamId_idx").on(table.teamId),
    index("team_member_userId_idx").on(table.userId),
  ],
);

/* =========================
   CUSTOM SCHEMA
========================= */

export const permission = pgTable("permission", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  label: text("label"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const userPermission = pgTable(
  "user_permission",
  {
    id: text("id").primaryKey(),

    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),

    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),

    permissionKey: text("permission_key").notNull(), // "project.create"

    allowed: boolean("allowed").notNull(),

    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("user_permission_user_idx").on(table.userId),
    index("user_permission_org_idx").on(table.organizationId),

    // prevent duplicate override
    uniqueIndex("user_permission_unique").on(
      table.userId,
      table.organizationId,
      table.permissionKey,
    ),
  ],
);

// Per-org override of whether a given approval-type permission key allows
// the record owner to act on their own submission (e.g. approve their own
// claim). Absence of a row for an org+key means "use the hardcoded default"
// in lib/approvals/constants.ts — only an explicit admin change ever
// inserts a row here.
export const approvalSetting = pgTable(
  "approval_setting",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    permissionKey: text("permission_key").notNull(), // e.g. "claim:approve"
    selfActionAllowed: boolean("self_action_allowed").notNull(),
    // Does the document need approval at all (only the keys in OPTIONAL_APPROVAL_KEYS)? null: the default
    // (yes). false: submitting it confirms it at once, as the submitter (lib/approvals/required.ts)
    approvalRequired: boolean("approval_required"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("approval_setting_org_idx").on(table.organizationId),
    uniqueIndex("approval_setting_org_key_uidx").on(table.organizationId, table.permissionKey),
  ],
);

// The set of permission keys an org has designated as a default baseline —
// granted to every current member when checked (via /dashboard/admin/default-permissions)
// and to every future member automatically at invite-accept time. Presence
// of a row means "checked"; unchecking deletes the row. Unchecking never
// retroactively revokes the permission from members who already have it —
// see lib/permissions/grant-defaults.ts.
export const orgDefaultPermission = pgTable(
  "org_default_permission",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    permissionKey: text("permission_key").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("org_default_permission_org_idx").on(table.organizationId),
    uniqueIndex("org_default_permission_org_key_uidx").on(table.organizationId, table.permissionKey),
  ],
);

// Permission keys an org has flagged as sensitive (e.g. Delete Supplier,
// Remove Members) on /dashboard/admin/default-permissions. Purely a UI/UX
// gate: turning a flagged permission ON as a default requires the acting
// admin to re-enter their account password first (see setSensitiveDefaultPermission
// in server/default-permissions.ts). Turning it off, and marking/unmarking
// the flag itself, need no password — only granting a sensitive permission does.
export const sensitivePermission = pgTable(
  "sensitive_permission",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    permissionKey: text("permission_key").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("sensitive_permission_org_idx").on(table.organizationId),
    uniqueIndex("sensitive_permission_org_key_uidx").on(table.organizationId, table.permissionKey),
  ],
);

/* =========================
   RELATIONS
========================= */
export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  members: many(member),
  invitations: many(invitation),
  userPermissions: many(userPermission),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const organizationRelations = relations(organization, ({ many }) => ({
  members: many(member),
  invitations: many(invitation),
  organizationRoles: many(organizationRole),
  userPermissions: many(userPermission),
}));

export const organizationRoleRelations = relations(
  organizationRole,
  ({ one }) => ({
    organization: one(organization, {
      fields: [organizationRole.organizationId],
      references: [organization.id],
    }),
  }),
);

export const memberRelations = relations(member, ({ one }) => ({
  organization: one(organization, {
    fields: [member.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [member.userId],
    references: [user.id],
  }),
}));

export const invitationRelations = relations(invitation, ({ one }) => ({
  organization: one(organization, {
    fields: [invitation.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [invitation.inviterId],
    references: [user.id],
  }),
}));

export const permissionRelations = relations(permission, ({ many }) => ({
  userPermissions: many(userPermission),
}));

export const userPermissionRelations = relations(userPermission, ({ one }) => ({
  user: one(user, {
    fields: [userPermission.userId],
    references: [user.id],
  }),
  organization: one(organization, {
    fields: [userPermission.organizationId],
    references: [organization.id],
  }),
}));

export const teamRelations = relations(team, ({ one, many }) => ({
  organization: one(organization, {
    fields: [team.organizationId],
    references: [organization.id],
  }),
  members: many(teamMember),
}));

export const teamMemberRelations = relations(teamMember, ({ one }) => ({
  team: one(team, {
    fields: [teamMember.teamId],
    references: [team.id],
  }),
  user: one(user, {
    fields: [teamMember.userId],
    references: [user.id],
  }),
}));

/* ============================================================================================================================================================================================================================================
   BETTER-AUTH ENDS HERE
=============================================================================================================================================================================================================================================== */

export const profile = pgTable("profile", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),

  // Personal
  fullname: text("fullname"),
  icNumber: text("ic_number"),
  taxNo: text("tax_no"), // TIN No.
  epfNo: text("epf_no"),
  socsoNo: text("socso_no"),
  dateOfBirth: date("date_of_birth"),
  gender: text("gender"), // male | female
  nationality: text("nationality"),
  race: text("race"),
  maritalStatus: text("marital_status"), // single | married | divorced | widowed

  // Contact
  mailingAddress: text("mailing_address"),
  permanentAddress: text("permanent_address"),
  phoneNumbers: json("phone_numbers").$type<string[]>().default([]),
  personalEmail: text("personal_email"),

  // Emergency Contact 1
  emergencyName1: text("emergency_name1"),
  emergencyRelationship1: text("emergency_relationship1"),
  emergencyPhone1: text("emergency_phone1"),
  emergencyAddress1: text("emergency_address1"),

  // Emergency Contact 2
  emergencyName2: text("emergency_name2"),
  emergencyRelationship2: text("emergency_relationship2"),
  emergencyPhone2: text("emergency_phone2"),
  emergencyAddress2: text("emergency_address2"),

  // Banking
  bankName: text("bank_name"),
  bankAccountNo: text("bank_account_no"),
  bankAccountHolder: text("bank_account_holder"),
  bankBookUrl: text("bank_book_url"), // R2 key

  // Employment
  jobTitle: text("job_title"),
  department: text("department"),
  employmentType: text("employment_type"), // full-time | part-time
  employmentStatus: text("employment_status"), // probation | permanent

  // Education
  educationLevel: text("education_level"), // spm | diploma | sijil | degree | master | phd
  fieldOfStudy: text("field_of_study"),

  // PDPA
  pdpaConsent: boolean("pdpa_consent").default(false).notNull(),
  pdpaConsentAt: timestamp("pdpa_consent_at"),

  // System
  organizationId: text("organization_id").references(() => organization.id, {
    onDelete: "set null",
  }),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const profileRelations = relations(profile, ({ one }) => ({
  user: one(user, {
    fields: [profile.userId],
    references: [user.id],
  }),
  organization: one(organization, {
    fields: [profile.organizationId],
    references: [organization.id],
  }),
}));

export const product = pgTable(
  "product",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),

    // Product details
    productCode: text("product_code").notNull(),
    description: text("description"),
    sellingUnitPrice: text("selling_unit_price"),
    sellingPriceCurrency: text("selling_price_currency").notNull().default("MYR"),
    costUnitPrice: text("cost_unit_price"),
    costPriceCurrency: text("cost_price_currency"),
    uom: text("uom"),
    supplier: text("supplier"),
    brand: text("brand"),

    // Rental flag
    isRental: boolean("is_rental").default(false).notNull(),
    // Opt-in per-product: when true, each physical unit is tracked
    // individually (serial number, status, current location) in the
    // asset_unit table rather than just contributing to an aggregate qty.
    requiresSerialTracking: boolean("requires_serial_tracking").default(false).notNull(),

    // Sourcing: trading | oem | both (null = inherit org's businessType default).
    // "both" means this product swings either way per order — SO items must
    // pick one explicitly rather than silently inheriting it.
    sourcingType: text("sourcing_type"),
    // OEM / private-label spec — only meaningful when sourcingType is oem/both.
    designBrandName: text("design_brand_name"), // reference brand to match spec against, e.g. "geister"
    designBrandCode: text("design_brand_code"), // reference catalog code, e.g. "10-3620"
    privateLabelCode: text("private_label_code"), // own code to emboss, e.g. "F680-18DP"
    embossRequired: boolean("emboss_required").default(false).notNull(),
    qrCodeRequired: boolean("qr_code_required").default(false).notNull(),

    // Image
    imageKey: text("image_key"), // R2 key for product catalogue image
    imageUploadedAt: timestamp("image_uploaded_at"), // bumped on every image upload for cache-busting

    // Certificate
    mdaRegistrationNo: text("mda_registration_no"),
    mdaPageNo: text("mda_page_no"),
    mdaValidFrom: timestamp("mda_valid_from", { mode: "string" }),
    mdaExpiredOn: timestamp("mda_expired_on", { mode: "string" }),
    mdaPdfFile: text("mda_pdf_file"),

    // Coordinates
    mdaMatchX: text("mda_match_x"),
    mdaMatchY: text("mda_match_y"),
    mdaRowHeight: text("mda_row_height"),
    mdaPageWidth: text("mda_page_width"),
    mdaPageHeight: text("mda_page_height"),

    // Lifecycle: "active" or "discontinued". A discontinued product stays in the database (old quotations, orders and
    // stock history point at it) but can no longer be put on a new quotation.
    status: text("status").notNull().default("active"),
    discontinuedAt: timestamp("discontinued_at"),
    discontinuedNote: text("discontinued_note"),
    // product code of the item that takes its place (shown wherever the discontinued product turns up)
    replacedByCode: text("replaced_by_code"),

    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("product_code_org_uidx").on(
      table.productCode,
      table.organizationId,
    ),
    index("product_org_idx").on(table.organizationId),
  ],
);

export const productRelations = relations(product, ({ one }) => ({
  organization: one(organization, {
    fields: [product.organizationId],
    references: [organization.id],
  }),
}));

/* =========================
   INVENTORY
========================= */

export const stockLevel = pgTable(
  "stock_level",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    warehouseLabel: text("warehouse_label").notNull().default("Default"),
    quantity: text("quantity").notNull().default("0"),
    reservedQty: text("reserved_qty").notNull().default("0"),
    unitCost: text("unit_cost"),
    reorderPoint: text("reorder_point"),
    maxStock: text("max_stock"),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("stock_level_product_wh_uidx").on(t.productId, t.organizationId, t.warehouseLabel),
    index("stock_level_org_idx").on(t.organizationId),
    index("stock_level_wh_idx").on(t.organizationId, t.warehouseLabel),
  ],
);

export const stockMovement = pgTable(
  "stock_movement",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    productCode: text("product_code").notNull(),
    warehouseLabel: text("warehouse_label").notNull().default("Default"),
    warehouseTo: text("warehouse_to"),      // only for TRANSFER movements
    // STOCK_IN | STOCK_OUT | ADJUSTMENT | RETURN | OPENING | TRANSFER
    movementType: text("movement_type").notNull(),
    quantity: text("quantity").notNull(),   // signed: positive = in, negative = out
    balanceAfter: text("balance_after"),    // set at approval time
    unitCost: text("unit_cost"),
    // PURCHASE_ORDER | SALES_ORDER | DELIVERY_ORDER | MANUAL
    referenceType: text("reference_type").notNull().default("MANUAL"),
    referenceId: text("reference_id"),
    referenceNo: text("reference_no"),
    notes: text("notes"),
    serialNo: text("serial_no"),
    lotNo: text("lot_no"),
    expiryDate: timestamp("expiry_date"),
    lotId: text("lot_id"),   // FK to stock_lot — populated at approval time
    unitId: text("unit_id"), // FK to asset_unit — populated for serial-tracked products
    // Stock-in of a serial number: register the unit as SALE or RENTAL once
    // the movement is approved (kept here while it waits for approval)
    intendedUse: text("intended_use"),
    // PENDING | APPROVED | REJECTED
    status: text("status").notNull().default("PENDING"),
    reviewedBy: text("reviewed_by").references(() => user.id),
    reviewedAt: timestamp("reviewed_at"),
    reviewComment: text("review_comment"),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("stock_movement_product_idx").on(t.productId, t.organizationId),
    index("stock_movement_type_idx").on(t.movementType),
    index("stock_movement_org_idx").on(t.organizationId),
    index("stock_movement_created_idx").on(t.createdAt),
  ],
);

export const stockLevelRelations = relations(stockLevel, ({ one }) => ({
  organization: one(organization, { fields: [stockLevel.organizationId], references: [organization.id] }),
  product: one(product, { fields: [stockLevel.productId], references: [product.id] }),
}));

export const stockMovementRelations = relations(stockMovement, ({ one }) => ({
  organization: one(organization, { fields: [stockMovement.organizationId], references: [organization.id] }),
  product: one(product, { fields: [stockMovement.productId], references: [product.id] }),
  createdByUser: one(user, { fields: [stockMovement.createdBy], references: [user.id] }),
}));

// ── Stock lots (per-lot tracking) ────────────────────────────────────────

export const stockLot = pgTable(
  "stock_lot",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    warehouseLabel: text("warehouse_label").notNull().default("Default"),
    lotNo: text("lot_no").notNull(),
    expiryDate: timestamp("expiry_date"),
    quantity: text("quantity").notNull().default("0"),
    reservedQty: text("reserved_qty").notNull().default("0"),
    unitCost: text("unit_cost"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("stock_lot_product_wh_lot_uidx").on(t.productId, t.organizationId, t.warehouseLabel, t.lotNo),
    index("stock_lot_org_idx").on(t.organizationId),
    index("stock_lot_expiry_idx").on(t.expiryDate),
  ],
);

export const stockLotRelations = relations(stockLot, ({ one }) => ({
  organization: one(organization, { fields: [stockLot.organizationId], references: [organization.id] }),
  product: one(product, { fields: [stockLot.productId], references: [product.id] }),
}));

// ── Serialized asset units (per-unit tracking, opt-in per product) ────────
// One row per physical unit, ever. Sits alongside stockLevel/stockLot (which
// keep tracking aggregate quantity exactly as before) rather than replacing
// them — mirrors the stockLot/lotId precedent: a chokepoint that owns a
// piece of state, whose id gets stamped back onto the stockMovement row that
// caused the change.
export const assetUnit = pgTable(
  "asset_unit",
  {
    id: text("id").primaryKey(),
    // Home org — where the unit was first received/registered.
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    serialNo: text("serial_no").notNull(),

    // IN_STOCK | WITH_REP | ON_LOAN | SOLD | IN_REPAIR | DISPOSED
    status: text("status").notNull().default("IN_STOCK"),

    // SALE | RENTAL — fixed when the unit enters inventory (registration or,
    // later, Goods Receipt), not a per-DO choice. Case DO reads this to
    // decide CASE_USE vs LOAN_OUT for the unit instead of asking the person
    // creating the DO to classify it themselves.
    intendedUse: text("intended_use").notNull().default("SALE"),

    // Current custody — can be a sibling org's ledger (mirrors the same
    // cross-org awareness resolveFieldStockOrg already needs for Case DO).
    currentOrgId: text("current_org_id").references(() => organization.id, { onDelete: "set null" }),
    currentWarehouseLabel: text("current_warehouse_label"),
    currentHolderUserId: text("current_holder_user_id").references(() => user.id, { onDelete: "set null" }),
    currentCustomerId: text("current_customer_id").references((): AnyPgColumn => customer.id, { onDelete: "set null" }),

    // Provenance of how this row was born.
    referenceType: text("reference_type").notNull().default("MANUAL"), // MANUAL | PURCHASE_ORDER
    referenceId: text("reference_id"),
    referenceNo: text("reference_no"),
    notes: text("notes"),

    registeredBy: text("registered_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("asset_unit_org_product_serial_uidx").on(t.organizationId, t.productId, t.serialNo),
    index("asset_unit_org_idx").on(t.organizationId),
    index("asset_unit_status_idx").on(t.organizationId, t.status),
    index("asset_unit_holder_idx").on(t.currentHolderUserId),
  ],
);

export const assetUnitRelations = relations(assetUnit, ({ one }) => ({
  organization: one(organization, { fields: [assetUnit.organizationId], references: [organization.id] }),
  product: one(product, { fields: [assetUnit.productId], references: [product.id] }),
}));

// ── Staff stock requests ──────────────────────────────────────────────────

export const stockRequest = pgTable(
  "stock_request",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    requestedBy: text("requested_by").notNull().references(() => user.id),
    productId: text("product_id").notNull().references(() => product.id),
    productCode: text("product_code").notNull(),
    warehouseFrom: text("warehouse_from").notNull().default("Default"),
    qty: text("qty").notNull(),
    notes: text("notes"),
    // pending | approved | rejected | fulfilled
    status: text("status").notNull().default("pending"),
    approvedBy: text("approved_by").references(() => user.id),
    approvedQty: text("approved_qty"),
    approvedAt: timestamp("approved_at"),
    approvedNotes: text("approved_notes"),
    fulfilledAt: timestamp("fulfilled_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("stock_request_org_idx").on(t.organizationId),
    index("stock_request_user_idx").on(t.requestedBy, t.organizationId),
    index("stock_request_status_idx").on(t.status, t.organizationId),
  ],
);

export const staffStockLimit = pgTable(
  "staff_stock_limit",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id),
    productId: text("product_id").notNull().references(() => product.id),
    maxQty: text("max_qty").notNull(),
    setBy: text("set_by").notNull().references(() => user.id),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("staff_stock_limit_uidx").on(t.organizationId, t.userId, t.productId),
    index("staff_stock_limit_org_idx").on(t.organizationId),
  ],
);

export const stockRequestRelations = relations(stockRequest, ({ one }) => ({
  organization: one(organization, { fields: [stockRequest.organizationId], references: [organization.id] }),
  requestedByUser: one(user, { fields: [stockRequest.requestedBy], references: [user.id] }),
  product: one(product, { fields: [stockRequest.productId], references: [product.id] }),
}));

export const staffStockLimitRelations = relations(staffStockLimit, ({ one }) => ({
  organization: one(organization, { fields: [staffStockLimit.organizationId], references: [organization.id] }),
  user: one(user, { fields: [staffStockLimit.userId], references: [user.id] }),
  product: one(product, { fields: [staffStockLimit.productId], references: [product.id] }),
}));

export const organizationProfile = pgTable("organization_profile", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),

  // SSM
  oldSsmNo: text("old_ssm_no"),
  newSsmNo: text("new_ssm_no"),
  ssmCertUrl: text("ssm_cert_url"), // R2 key

  // Company info
  companyName: text("company_name"),
  taxNo: text("tax_no"), // TIN No.
  taxCertUrl: text("tax_cert_url"), // R2 key
  companyAddress: text("company_address"),

  // Warehouse addresses — list
  warehouseAddresses: json("warehouse_addresses")
    .$type<{ label: string; address: string }[]>()
    .default([]),

  // MOF
  mofNo: text("mof_no"),
  mofValidity: timestamp("mof_validity", { mode: "string" }),
  mofCertUrl: text("mof_cert_url"), // R2 key

  // PKK
  pkkNo: text("pkk_no"),
  pkkCertUrl: text("pkk_cert_url"), // R2 key

  // Whether this company may trade with its sister companies (a PO to one of them, which auto-creates a
  // Sales Order there). Off blocks those POs, here and when this company is the one supplying.
  allowIntercompany: boolean("allow_intercompany").notNull().default(true),

  // Branding
  logoKey: text("logo_key"), // R2 key for company logo
  brandColor: text("brand_color"), // hex e.g. "#1a56db"
  slateTextColor: text("slate_text_color"),    // slate: text accent colour (labels, codes, headers)
  slateHeadingColor: text("slate_heading_color"), // slate: company name + QUOTATION label colour
  slateInfoFontSize: text("slate_info_font_size"), // slate: info section font size (small | normal | large)
  templateStyle: text("template_style").default("corporate"), // corporate | modern | bold

  // PDF download template: affirma | nexus | slate
  pdfTemplate: text("pdf_template").default("affirma"),
  titlePosition: text("title_position").default("stamp"), // stamp | table-banner
  tableFontSize: text("table_font_size").default("normal"), // small | normal | large

  // Header customisation
  headerLayout: text("header_layout").default("standard"), // standard | logo-top | centered | text-only
  orgNameSize: text("org_name_size").default("medium"), // small | medium | large | xlarge
  orgNameBold: integer("org_name_bold").default(1),
  orgNameUppercase: integer("org_name_uppercase").default(0),
  orgInfoSide: text("org_info_side").default("left"), // left | right — which side the org info panel is on
  quotationLabelSize: text("quotation_label_size").default("normal"), // small | normal | large
  quotationLabelBold: integer("quotation_label_bold").default(1),
  quotationLabelUppercase: integer("quotation_label_uppercase").default(1),
  quotationLabelAlign: text("quotation_label_align").default("right"), // left | center | right

  // Table style
  tableRowStyle: text("table_row_style").default("default"), // default | simple | rounded
  showCodeColumn: integer("show_code_column").default(1),

  // Quotation number format: A | B | C
  quotationNoFormat: text("quotation_no_format").default("A"),

  // Business model: trading | oem | both — governs whether products/SO items
  // expose OEM sourcing (design reference + private-label emboss spec).
  businessType: text("business_type").default("trading"),

  // Phone / Contact
  phone: text("phone"),
  email: text("email"),
  website: text("website"),

  // MDA
  mdaEstablishmentNo: text("mda_establishment_no"),
  // Two digits, unique inside the owner's group of organizations: the company part of lot numbers (01-260005-052-24)
  companyCode: text("company_code"),
  mdaEstablishmentValidity: timestamp("mda_establishment_validity", {
    mode: "string",
  }),
  mdaCertUrl: text("mda_cert_url"),

  // Attention block style (customer info section)
  attentionNameSize: text("attention_name_size").default("medium"), // small | medium | large | xlarge
  attentionNameBold: integer("attention_name_bold").default(1),

  // Quotation detail block style (right-side info section)
  detailFontSize: text("detail_font_size").default("normal"), // small | normal | large
  detailFontBold: integer("detail_font_bold").default(0),
  detailAlignment: text("detail_alignment").default("right"), // left | right

  // Bank statement
  bankStatementUrl: text("bank_statement_url"),

  // Lampiran
  lampiran12Url: text("lampiran12_url"),
  lampiran13Url: text("lampiran13_url"),

  // Delivery order PDF — boxes after the item table (customer-facing copies):
  // terms / notes (one per line), the primary bank account for payment, and
  // a "received in good order" box for the customer's name, signature, date
  doFooterNotes: text("do_footer_notes"),
  doShowBank: integer("do_show_bank").notNull().default(1),
  doShowReceivedBy: integer("do_show_received_by").notNull().default(1),

  // Banking
  bankingInfo: json("banking_info")
    .$type<
      {
        id: string;
        bankName: string;
        branchName: string;
        accountHolder: string;
        accountNo: string;
        accountType: string;
        swiftCode: string;
        isPrimary: boolean;
      }[]
    >()
    .default([]),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const organizationProfileRelations = relations(
  organizationProfile,
  ({ one }) => ({
    organization: one(organization, {
      fields: [organizationProfile.organizationId],
      references: [organization.id],
    }),
  }),
);

export const customer = pgTable(
  "customer",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    title: text("title"), // Dr, Mr, Ms, Mdm, Prof
    name: text("name").notNull(),
    organizationName: text("organization_name"),
    organizationAddress: text("organization_address"),
    position: text("position"), // ← rename from department
    department: text("department"), // ← keep as separate field
    contactNo: text("contact_no"), // ← add
    email: text("email"),
    // Marks this customer record as actually representing one of the same
    // owner's other organizations — auto-provisioned (and reused on
    // subsequent orders) when a linked supplier's PO gets confirmed, see
    // server/intercompany.ts. Mirrors supplier.linkedOrganizationId on the
    // buy side.
    linkedOrganizationId: text("linked_organization_id").references(() => organization.id, { onDelete: "set null" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [index("customer_org_idx").on(t.organizationId)],
);

export const customerRelations = relations(customer, ({ one, many }) => ({
  organization: one(organization, {
    fields: [customer.organizationId],
    references: [organization.id],
  }),
  createdByUser: one(user, {
    fields: [customer.createdBy],
    references: [user.id],
  }),
  companies: many(customerCompany),
}));

// ── Many-to-many: customer ↔ shared org entity ──────────────────────────────

export const customerOrganization = pgTable(
  "customer_organization",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    address: text("address"),
    phone: text("phone"),
    email: text("email"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    index("customer_organization_org_idx").on(t.organizationId),
    uniqueIndex("customer_organization_name_uidx").on(t.organizationId, t.name),
  ],
);

export const customerOrganizationRelations = relations(customerOrganization, ({ one, many }) => ({
  organization: one(organization, {
    fields: [customerOrganization.organizationId],
    references: [organization.id],
  }),
  companies: many(customerCompany),
}));

export const customerCompany = pgTable(
  "customer_company",
  {
    id: text("id").primaryKey(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customer.id, { onDelete: "cascade" }),
    customerOrganizationId: text("customer_organization_id")
      .references(() => customerOrganization.id, { onDelete: "set null" }),
    position: text("position"),
    department: text("department"),
    isPrimary: boolean("is_primary").default(false).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("customer_company_customer_idx").on(t.customerId)],
);

export const customerCompanyRelations = relations(customerCompany, ({ one }) => ({
  customer: one(customer, {
    fields: [customerCompany.customerId],
    references: [customer.id],
  }),
  organization: one(customerOrganization, {
    fields: [customerCompany.customerOrganizationId],
    references: [customerOrganization.id],
  }),
}));

/* ============================================================================================================================================================================================================================================
   QUOTATION TABLE
=============================================================================================================================================================================================================================================== */

export type PaymentOption =
  | { type: "lump_sum";   label: string; discountPct?: number; note?: string }
  | { type: "instalment"; label: string; deposit: string; monthly: string; months: number; lastMonth?: string; note?: string };

// ── Quotation ──────────────────────────────────────────────────────────────
export const quotation = pgTable(
  "quotation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),

    // Running number
    quotationNo: text("quotation_no").notNull(), // e.g. BMS-QT-2025-0001

    // Mode
    mode: text("mode").notNull().default("single"), // single | comparison

    // Comparison group — shared across all quotations created together
    groupId: text("group_id"),
    isDummy: integer("is_dummy").notNull().default(0), // 1 = dummy (non-active org)

    // Customer
    customerId: text("customer_id").references(() => customer.id),
    customerSnapshot: json("customer_snapshot").$type<{
      title?: string;
      name: string;
      position?: string;
      department?: string;
      email?: string;
      contactNo?: string;
      organizationName?: string;
      organizationAddress?: string;
    }>(),

    // Sales metadata
    salesPersonId: text("sales_person_id").references(() => user.id),
    salesPersonName: text("sales_person_name"),
    associateSalesPersons: json("associate_sales_persons").$type<{ id: string; name: string }[]>(),
    preparedById: text("prepared_by_id").references(() => user.id),
    preparedByName: text("prepared_by_name"),
    validUntil: timestamp("valid_until"),
    notes: text("notes"),
    deliveryTerm: text("delivery_term"),
    paymentTerm: text("payment_term"),
    returnPolicy: text("return_policy"),
    warranty: text("warranty"),
    paymentOptions: json("payment_options").$type<PaymentOption[]>(),

    // Pricing
    subtotal: text("subtotal").notNull().default("0"),
    overallDiscountPct: text("overall_discount_pct").default("0"),
    overallDiscountAmt: text("overall_discount_amt").default("0"),
    sst: text("sst").default("0"),
    sstPct: text("sst_pct").default("0"),
    grandTotal: text("grand_total").notNull().default("0"),

    // Options
    includeCatalogue: integer("include_catalogue").notNull().default(1),
    includeMdaCerts: integer("include_mda_certs").notNull().default(1),
    showUnitPrice: integer("show_unit_price").notNull().default(1), // kept for compat, always true
    showTotalPrice: integer("show_total_price").notNull().default(1),
    showItemizeDiscount: integer("show_itemize_discount").notNull().default(0),
    showProductCode: integer("show_product_code").notNull().default(1),
    showItemizedPricing: integer("show_itemized_pricing").notNull().default(1),

    // Attached documents
    inclMof: integer("incl_mof").notNull().default(1),
    inclSsm: integer("incl_ssm").notNull().default(1),
    inclTcc: integer("incl_tcc").notNull().default(1),
    inclBankStatement: integer("incl_bank_statement").notNull().default(1),
    inclMdaEstablishment: integer("incl_mda_establishment")
      .notNull()
      .default(1),
    inclLampiran12: integer("incl_lampiran12").notNull().default(1),
    inclLampiran13: integer("incl_lampiran13").notNull().default(1),

    // The company's own uploaded documents (organization_document ids) appended to the quotation PDF
    customDocIds: json("custom_doc_ids").$type<string[]>().default([]).notNull(),

    // Document
    title: text("title").default("Loose Items"),
    sets: integer("sets").notNull().default(1),

    // Government project batch — links all quotations from one createGovernmentBatch call
    govBatchId: text("gov_batch_id"),

    // Revision tracking
    revisionNo: integer("revision_no").notNull().default(0),
    originalQuotationId: text("original_quotation_id"), // no FK reference to avoid self-ref complexity

    // Status
    status: text("status").notNull().default("draft"), // draft | final

    categoryIds: json("category_ids").$type<string[]>().default([]).notNull(),

    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("quotation_no_org_uidx").on(t.organizationId, t.quotationNo),
    index("quotation_org_idx").on(t.organizationId),
  ],
);

// ── Quotation items ────────────────────────────────────────────────────────
export const quotationItem = pgTable(
  "quotation_item",
  {
    id: text("id").primaryKey(),
    quotationId: text("quotation_id")
      .notNull()
      .references(() => quotation.id, { onDelete: "cascade" }),

    // Spreadsheet row data
    sortOrder: integer("sort_order").notNull().default(0),
    rowNo: text("row_no").notNull(),
    sku: text("sku"),
    productCode: text("product_code"),
    description: text("description"),
    qty: text("qty").notNull().default("1"),
    uom: text("uom"),
    unitPrice: text("unit_price").default("0"),
    discountPct: text("discount_pct").default("0"),
    discountAmt: text("discount_amt").default("0"),
    totalPrice: text("total_price").default("0"),

    // From product DB
    productId: text("product_id"),
    productName: text("product_name"),
    imageKey: text("image_key"), // R2 key for catalogue image
    mdaRegNo: text("mda_reg_no"),
    mdaValidity: text("mda_validity"),
    hasCert: integer("has_cert").default(0),
    hasPrice: integer("has_price").default(0),

    // Source flags — which columns came from spreadsheet vs DB vs user edit
    descriptionSource: text("description_source").default("db"), // db | sheet | user
    priceSource: text("price_source").default("db"), // db | sheet | user
    uomSource: text("uom_source").default("db"), // db | sheet
    discountSource: text("discount_source"),  // user (only set when user edits)
    setQtySource: text("set_qty_source"),     // user (only set when user edits)

    // Sell / rent
    lineType: text("line_type").notNull().default("sell"), // sell | rent
    rentalDuration: text("rental_duration"),               // e.g. "12"
    rentalUnit: text("rental_unit"),                       // day | week | month | year

    // Set grouping
    setGroupId: text("set_group_id"),    // UUID shared by all items in the same set
    setGroupLabel: text("set_group_label"), // e.g. "ICU Package"
    setSubtitle: text("set_subtitle"),   // shown under the set name; identical for every item of a set
    setPrice: text("set_price"),         // price of ONE set when the set is priced as a whole; identical for every item of a set
    setQty: text("set_qty"),             // how many sets (multiplier), stored per-item

    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("quotation_item_quotation_idx").on(t.quotationId)],
);

// ── Quotation running number counter ──────────────────────────────────────
export const quotationCounter = pgTable("quotation_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

// Relations
export const quotationRelations = relations(quotation, ({ one, many }) => ({
  organization: one(organization, {
    fields: [quotation.organizationId],
    references: [organization.id],
  }),
  customer: one(customer, {
    fields: [quotation.customerId],
    references: [customer.id],
  }),
  createdByUser: one(user, {
    fields: [quotation.createdBy],
    references: [user.id],
  }),
  salesPerson: one(user, {
    fields: [quotation.salesPersonId],
    references: [user.id],
  }),
  items: many(quotationItem),
}));

export const quotationItemRelations = relations(quotationItem, ({ one }) => ({
  quotation: one(quotation, {
    fields: [quotationItem.quotationId],
    references: [quotation.id],
  }),
}));

/* ============================================================================================================================================================================================================================================
   HUMAN RESOURCES TABLE
=============================================================================================================================================================================================================================================== */
// Payroll period — e.g. "May 2025"
export const payrollPeriod = pgTable(
  "payroll_period",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    month: integer("month").notNull(), // 1-12
    year: integer("year").notNull(),
    label: text("label").notNull(), // "May 2025"
    status: text("status").notNull().default("draft"), // draft | approved | published
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: timestamp("approved_at"),
    publishedAt: timestamp("published_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("payroll_period_month_year_org_uidx").on(
      t.organizationId,
      t.month,
      t.year,
    ),
    index("payroll_period_org_idx").on(t.organizationId),
  ],
);

// Tax relief types HR defines (self, spouse, medical…) and what each employee gets
export const taxReliefType = pgTable(
  "tax_relief_type",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    defaultAmount: numeric("default_amount", { precision: 12, scale: 2 }).notNull().default("0"), // yearly
    maxAmount: numeric("max_amount", { precision: 12, scale: 2 }), // yearly cap, null = none
    appliesToAll: boolean("applies_to_all").notNull().default(false), // every employee gets the default unless changed
    linkEpf: boolean("link_epf").notNull().default(false), // amount = the employee's actual EPF (yearly), up to the cap
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("tax_relief_type_org_name_uidx").on(t.organizationId, t.name)],
);

export const employeeTaxRelief = pgTable(
  "employee_tax_relief",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    reliefTypeId: text("relief_type_id")
      .notNull()
      .references(() => taxReliefType.id, { onDelete: "cascade" }),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull().default("0"), // yearly; 0 = excluded
  },
  (t) => [
    uniqueIndex("employee_tax_relief_uidx").on(t.userId, t.reliefTypeId),
    index("employee_tax_relief_org_idx").on(t.organizationId),
  ],
);

// Audit log of published payroll periods taken back to draft
export const payrollPeriodRecall = pgTable(
  "payroll_period_recall",
  {
    id: text("id").primaryKey(),
    periodId: text("period_id")
      .notNull()
      .references(() => payrollPeriod.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    recalledBy: text("recalled_by")
      .notNull()
      .references(() => user.id),
    reason: text("reason").notNull(),
    payslipCount: integer("payslip_count").notNull().default(0),
    recalledAt: timestamp("recalled_at").defaultNow().notNull(),
  },
  (t) => [index("payroll_period_recall_period_idx").on(t.periodId)],
);

// What HR wants shown on the payslip PDF (see lib/payroll/pdf-settings.ts)
export const payslipPdfSetting = pgTable("payslip_pdf_setting", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  settings: json("settings").notNull().default({}),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Pay items: HR-defined earning / deduction types with statutory flags
export const payItem = pgTable(
  "pay_item",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("earning"), // earning | deduction
    // Auto-calculated statutory deductions: epf | socso | eis | pcb. null = ordinary item.
    systemKey: text("system_key"),
    // fixed = type an amount; per_unit = quantity × rate (e.g. hours × RM20);
    // invoice_allowance = sum of the employee's pending case allowances (Allowance module);
    // auto = calculated by the payroll engine (statutory deductions)
    calcType: text("calc_type").notNull().default("fixed"),
    unitLabel: text("unit_label"), // per_unit: "case", "day", "hour"
    // invoice_allowance items: which commission type's earnings this item pays out
    commissionTypeId: text("commission_type_id"),
    rate: text("rate"), // per_unit: default rate per unit
    // Earnings: which statutory deductions this item is included in the base of
    inEpf: boolean("in_epf").notNull().default(false),
    inSocso: boolean("in_socso").notNull().default(false),
    inEis: boolean("in_eis").notNull().default(false),
    inPcb: boolean("in_pcb").notNull().default(false),
    recurring: boolean("recurring").notNull().default(true), // fixed monthly vs filled each month
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("pay_item_org_name_uidx").on(t.organizationId, t.name),
    index("pay_item_org_idx").on(t.organizationId),
  ],
);

// Per-employee salary structure: basic salary + recurring pay items
export const salaryStructure = pgTable(
  "salary_structure",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    basicSalary: text("basic_salary").notNull().default("0"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [uniqueIndex("salary_structure_org_user_uidx").on(t.organizationId, t.userId)],
);

export const salaryStructureItem = pgTable(
  "salary_structure_item",
  {
    id: text("id").primaryKey(),
    structureId: text("structure_id")
      .notNull()
      .references(() => salaryStructure.id, { onDelete: "cascade" }),
    payItemId: text("pay_item_id")
      .notNull()
      .references(() => payItem.id, { onDelete: "cascade" }),
    amount: text("amount").notNull().default("0"),
  },
  (t) => [uniqueIndex("salary_structure_item_uidx").on(t.structureId, t.payItemId)],
);

// Individual payslip per employee per period
export const payslip = pgTable(
  "payslip",
  {
    id: text("id").primaryKey(),
    periodId: text("period_id")
      .notNull()
      .references(() => payrollPeriod.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),

    // Employment snapshot (in case profile changes later)
    employeeName: text("employee_name").notNull(),
    icNumber: text("ic_number"),
    jobTitle: text("job_title"),
    department: text("department"),
    employmentType: text("employment_type"),
    bankName: text("bank_name"),
    bankAccountNo: text("bank_account_no"),
    bankAccountHolder: text("bank_account_holder"),

    // The only dedicated earning. Everything else (bonus, overtime, allowances,
    // EPF/SOCSO/EIS/PCB, other deductions) is a row in payslip_line, driven by
    // pay items (Payslip Settings).
    basicSalary: text("basic_salary").notNull(),

    // Computed totals
    grossPay: text("gross_pay").notNull(),
    totalDeductions: text("total_deductions").notNull(),
    netPay: text("net_pay").notNull(),
    // PCB base: basic salary + earnings marked for PCB (before tax relief)
    taxableIncome: text("taxable_income"),

    // Status
    status: text("status").notNull().default("draft"), // draft | published
    pdfUrl: text("pdf_url"), // R2 key after PDF is generated

    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("payslip_period_user_uidx").on(t.periodId, t.userId),
    index("payslip_user_idx").on(t.userId),
    index("payslip_period_idx").on(t.periodId),
  ],
);

// One row per earning / deduction / employer contribution on a payslip
export const payslipLine = pgTable(
  "payslip_line",
  {
    id: text("id").primaryKey(),
    payslipId: text("payslip_id")
      .notNull()
      .references(() => payslip.id, { onDelete: "cascade" }),
    // null when the pay item was deleted, or for a free-text line
    payItemId: text("pay_item_id").references(() => payItem.id, { onDelete: "set null" }),
    // epf | socso | eis | pcb for auto-calculated statutory lines, else null
    code: text("code"),
    kind: text("kind").notNull(), // earning | deduction | employer
    label: text("label").notNull(), // snapshot of the pay item name
    quantity: text("quantity"),
    rate: text("rate"),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [
    index("payslip_line_payslip_idx").on(t.payslipId),
    index("payslip_line_pay_item_idx").on(t.payItemId),
  ],
);

export const payrollPeriodRelations = relations(
  payrollPeriod,
  ({ one, many }) => ({
    organization: one(organization, {
      fields: [payrollPeriod.organizationId],
      references: [organization.id],
    }),
    createdByUser: one(user, {
      fields: [payrollPeriod.createdBy],
      references: [user.id],
    }),
    payslips: many(payslip),
  }),
);

export const payslipRelations = relations(payslip, ({ one }) => ({
  period: one(payrollPeriod, {
    fields: [payslip.periodId],
    references: [payrollPeriod.id],
  }),
  user: one(user, { fields: [payslip.userId], references: [user.id] }),
}));

/* ============================================================================================================================================================================================================================================
   SUPPLIER TABLE
=============================================================================================================================================================================================================================================== */

export const supplier = pgTable(
  "supplier",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    registrationNo: text("registration_no"),
    address: text("address"),
    contactPerson: text("contact_person"),
    contactNo: text("contact_no"),
    email: text("email"),
    notes: text("notes"),
    // Marks this supplier record as actually being one of the same owner's
    // other organizations — confirming a PO against it auto-creates a
    // matching Sales Order there (see maybeCreateIntercompanySalesOrder in
    // server/sales-order.ts). Set null (not cascaded) if that sibling org is
    // ever deleted, since the supplier record itself is still valid, just
    // no longer linked.
    linkedOrganizationId: text("linked_organization_id").references(() => organization.id, { onDelete: "set null" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [index("supplier_org_idx").on(t.organizationId)],
);

export const supplierRelations = relations(supplier, ({ one }) => ({
  organization: one(organization, {
    fields: [supplier.organizationId],
    references: [organization.id],
  }),
  createdByUser: one(user, {
    fields: [supplier.createdBy],
    references: [user.id],
  }),
}));

// Owner-level governance: restricts a real-world supplier (matched by name,
// not any one org's own supplier row — supplier records have no shared
// identity across orgs) to being dealt with directly by only one of the
// owner's organizations. Enforced in server/supplier-restrictions.ts's
// assertSupplierAllowed, called from supplier/PR/PO creation in every org.
// Scoped by ownerUserId (the actual invariant tying orgs together, same
// resolution getOwnerOrgIds itself uses) rather than any single
// organizationId, since the rule applies across every org that owner has.
/* =========================
   SPONSORSHIP
   The company sponsors an external party (doctor, hospital, association, event).
   Status: DRAFT -> PENDING -> CHECKED -> APPROVED -> CLOSED (REJECTED / CANCELLED on the way).
========================= */
export const sponsorship = pgTable(
  "sponsorship",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    sponsorshipNo: text("sponsorship_no").notNull(),
    requestedBy: text("requested_by").notNull().references(() => user.id),
    status: text("status").notNull().default("DRAFT"), // DRAFT | PENDING | CHECKED | APPROVED | REJECTED | CANCELLED | CLOSED
    recipientType: text("recipient_type").notNull().default("doctor"), // doctor | hospital | association | event | other
    recipientName: text("recipient_name").notNull().default(""),
    recipientOrganization: text("recipient_organization"),
    isHcp: boolean("is_hcp").notNull().default(false), // a healthcare professional
    isGovernment: boolean("is_government").notNull().default(false), // works at a government hospital / institution
    institutionApproved: boolean("institution_approved").notNull().default(false), // the institution's permission was obtained
    title: text("title").notNull().default(""),
    purpose: text("purpose").notNull().default(""),
    eventDateFrom: date("event_date_from"),
    eventDateTo: date("event_date_to"),
    venue: text("venue"),
    // for a sales order (and one product on it): its cost counts in that order's profit once approved (lib/sponsorship/for-so.ts)
    salesOrderId: text("sales_order_id").references(() => salesOrder.id, { onDelete: "set null" }),
    productCode: text("product_code"),
    totalRequested: text("total_requested").notNull().default("0"),
    approvedAmount: text("approved_amount"),
    declarationAccepted: boolean("declaration_accepted").notNull().default(false),
    checkedBy: text("checked_by").references(() => user.id),
    checkedAt: timestamp("checked_at"),
    checkComment: text("check_comment"),
    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: timestamp("approved_at"),
    approveComment: text("approve_comment"),
    rejectedBy: text("rejected_by").references(() => user.id),
    rejectedAt: timestamp("rejected_at"),
    rejectReason: text("reject_reason"),
    cancelledBy: text("cancelled_by").references(() => user.id),
    cancelledAt: timestamp("cancelled_at"),
    cancelReason: text("cancel_reason"),
    actualAmount: text("actual_amount"),
    paidAt: timestamp("paid_at"),
    paidBy: text("paid_by").references(() => user.id),
    paymentRef: text("payment_ref"),
    closedAt: timestamp("closed_at"),
    closedBy: text("closed_by").references(() => user.id),
    closeNote: text("close_note"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("sponsorship_no_org_uidx").on(t.organizationId, t.sponsorshipNo),
    index("sponsorship_sales_order_idx").on(t.salesOrderId),
    index("sponsorship_requester_idx").on(t.requestedBy, t.organizationId),
    index("sponsorship_status_idx").on(t.status, t.organizationId),
  ],
);

export const sponsorshipItem = pgTable(
  "sponsorship_item",
  {
    id: text("id").primaryKey(),
    sponsorshipId: text("sponsorship_id").notNull().references(() => sponsorship.id, { onDelete: "cascade" }),
    category: text("category").notNull().default("other"), // registration | travel | accommodation | meals | product | honorarium | other
    description: text("description").notNull().default(""),
    amount: text("amount").notNull().default("0"),
    actualAmount: text("actual_amount"),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("sponsorship_item_sponsorship_idx").on(t.sponsorshipId)],
);

export const sponsorshipDocument = pgTable(
  "sponsorship_document",
  {
    id: text("id").primaryKey(),
    sponsorshipId: text("sponsorship_id").notNull().references(() => sponsorship.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("other"), // invitation | quotation | approval-letter | receipt | other
    fileName: text("file_name").notNull(),
    fileKey: text("file_key").notNull(),
    fileSize: integer("file_size").notNull(),
    mimeType: text("mime_type").notNull(),
    uploadedBy: text("uploaded_by").notNull().references(() => user.id),
    uploadedAt: timestamp("uploaded_at").defaultNow().notNull(),
  },
  (t) => [index("sponsorship_document_sponsorship_idx").on(t.sponsorshipId)],
);

/* =========================
   PERFORMANCE REVIEW
   HR sets up templates and opens a review period; every employee in it gets a review that goes
   self-assessment -> manager review -> HR sign-off (status: self | manager | signoff | completed | cancelled).
========================= */
export const reviewTemplate = pgTable(
  "review_template",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    scaleMax: integer("scale_max").notNull().default(5),
    // written questions answered by the employee (e.g. achievements, challenges), copied into each review when it is opened
    questions: json("questions").$type<ReviewQuestionSnapshot[]>().notNull().default([]),
    // the reviewer's part HR makes required (the outcome and the reviewer's comments always are)
    requireNextReviewDate: boolean("require_next_review_date").notNull().default(false),
    requireActionPlan: boolean("require_action_plan").notNull().default(false),
    // how much the employee's own ratings count in the final score, in percent (0 = not at all, at most 50)
    selfShare: integer("self_share").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    index("review_template_org_idx").on(t.organizationId),
    // the name is unique inside the company, ignoring capitals and extra spaces (templateNameKey in lib/performance/core.ts)
    uniqueIndex("review_template_org_name_uidx").on(t.organizationId, sql`lower(btrim(regexp_replace(${t.name}, '\\s+', ' ', 'g')))`),
  ],
);

export const reviewCriterion = pgTable(
  "review_criterion",
  {
    id: text("id").primaryKey(),
    templateId: text("template_id").notNull().references(() => reviewTemplate.id, { onDelete: "cascade" }),
    section: text("section").notNull().default(""),
    name: text("name").notNull(),
    description: text("description"),
    weight: text("weight").notNull().default("1"),
    allowNa: boolean("allow_na").notNull().default(true), // "not applicable" may be chosen
    commentOnExtremes: boolean("comment_on_extremes").notNull().default(false), // a reviewer's lowest / highest rating needs a comment
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("review_criterion_template_idx").on(t.templateId)],
);

export const reviewPeriod = pgTable(
  "review_period",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    templateId: text("template_id").references(() => reviewTemplate.id, { onDelete: "set null" }),
    status: text("status").notNull().default("open"), // open | closed
    // HR's choice: the employee sees each reviewer's marks by name (true), or only the combined marks (false)
    showReviewerMarks: boolean("show_reviewer_marks").notNull().default(true),
    // HR's choice: may the reviewers of a review see each other's scores and comments? Off: each only their own.
    reviewersSeeEachOther: boolean("reviewers_see_each_other").notNull().default(false),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    closedAt: timestamp("closed_at"),
  },
  (t) => [index("review_period_org_idx").on(t.organizationId)],
);

// allowNa / commentOnExtremes / required are absent on reviews opened before they existed: N/A allowed, nothing required
export type ReviewCriterionSnapshot = { id: string; section: string; name: string; description: string; weight: number; allowNa?: boolean; commentOnExtremes?: boolean };
export type ReviewQuestionSnapshot = { id: string; label: string; help: string; required?: boolean };
export type ReviewPreviousGoal = { goal: string; action: string; completed: "Y" | "N" | ""; comments: string };
export type ReviewActionPlanRow = { goal: string; action: string; targetDate: string };
// One earlier round of a review that HR reopened after the employee disagreed: the manager's side as it was signed
// off, the employee's response, and why HR reopened it. Kept so the record shows what changed and why.
export type ReviewRound = {
  round: number;
  managerAnswers: Record<string, { rating: number | null; na: boolean; comment: string | null }>; // criterion id ->
  managerSummary: string | null;
  outcome: string | null;
  nextReviewDate: string | null;
  actionPlan: ReviewActionPlanRow[];
  finalScore: string | null;
  managerSubmittedAt: string | null;
  signedOffBy: string | null;
  signedOffAt: string | null;
  signoffComment: string | null;
  acknowledgedAt: string | null;
  employeeResponse: "agree" | "disagree" | null;
  employeeComment: string | null;
  reopenedBy: string;
  reopenedAt: string;
  reopenNote: string;
  // with more than one reviewer: the lead's share and the other reviewers' marks as they were (absent on older rounds)
  leadWeight?: number;
  coReviewers?: { userId: string; weight: number; summary: string | null; score: number | null; answers: Record<string, { rating: number | null; na: boolean; comment: string | null }> }[];
};

export const review = pgTable(
  "review",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    periodId: text("period_id").notNull().references(() => reviewPeriod.id, { onDelete: "cascade" }),
    employeeUserId: text("employee_user_id").notNull().references(() => user.id),
    reviewerUserId: text("reviewer_user_id").references(() => user.id), // the lead reviewer (others: review_reviewer)
    leadWeight: integer("lead_weight").notNull().default(100), // the lead's share of the score, against the others' weights
    status: text("status").notNull().default("self"), // self | manager | signoff | completed | cancelled
    templateName: text("template_name").notNull(),
    scaleMax: integer("scale_max").notNull().default(5),
    // the template's criteria as they were when the review was opened
    criteria: json("criteria").$type<ReviewCriterionSnapshot[]>().notNull(),
    // the template's written questions as they were when the review was opened, and the employee's answers (question id -> text)
    questions: json("questions").$type<ReviewQuestionSnapshot[]>().notNull().default([]),
    questionAnswers: json("question_answers").$type<Record<string, string>>().notNull().default({}),
    // who is reviewed and why (the header of the paper form)
    purpose: text("purpose"), // annual | confirmation
    employeeDesignation: text("employee_designation"),
    employeeDepartment: text("employee_department"),
    reviewerDesignation: text("reviewer_designation"),
    // progress on the goals of the last review (employee), and the reviewer's outcome + goals for the next period
    previousGoals: json("previous_goals").$type<ReviewPreviousGoal[]>().notNull().default([]),
    outcome: text("outcome"), // satisfactory | unsatisfactory | extension
    nextReviewDate: date("next_review_date"),
    actionPlan: json("action_plan").$type<ReviewActionPlanRow[]>().notNull().default([]),
    // copied from the template when the review was opened
    requireNextReviewDate: boolean("require_next_review_date").notNull().default(false),
    requireActionPlan: boolean("require_action_plan").notNull().default(false),
    selfShare: integer("self_share").notNull().default(0), // percent of the final score from the employee's own ratings
    acknowledgedAt: timestamp("acknowledged_at"), // the employee has read the signed-off review
    // given with the acknowledgment: agree | disagree, and the employee's comment (required when they disagree)
    employeeResponse: text("employee_response"),
    employeeComment: text("employee_comment"),
    // HR closed a disagreement by keeping the marks (the other way is reopening the review to the manager)
    disputeResolution: text("dispute_resolution"),
    disputeResolvedBy: text("dispute_resolved_by").references(() => user.id),
    disputeResolvedAt: timestamp("dispute_resolved_at"),
    // the earlier rounds, oldest first, when HR reopened the review after a disagreement
    history: json("history").$type<ReviewRound[]>().notNull().default([]),
    selfSummary: text("self_summary"),
    selfSubmittedAt: timestamp("self_submitted_at"),
    managerSummary: text("manager_summary"),
    managerSubmittedAt: timestamp("manager_submitted_at"),
    signoffComment: text("signoff_comment"),
    signedOffBy: text("signed_off_by").references(() => user.id),
    signedOffAt: timestamp("signed_off_at"),
    returnNote: text("return_note"), // why HR sent it back to the manager
    finalScore: text("final_score"), // weighted average of the manager's ratings, out of scaleMax
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("review_period_employee_uidx").on(t.periodId, t.employeeUserId),
    index("review_employee_idx").on(t.employeeUserId, t.organizationId),
    index("review_reviewer_idx").on(t.reviewerUserId, t.organizationId),
  ],
);

export const reviewAnswer = pgTable(
  "review_answer",
  {
    id: text("id").primaryKey(),
    reviewId: text("review_id").notNull().references(() => review.id, { onDelete: "cascade" }),
    criterionId: text("criterion_id").notNull(), // id inside review.criteria
    selfRating: integer("self_rating"),
    selfNa: boolean("self_na").notNull().default(false), // "not applicable": no rating, and not counted as missing
    selfComment: text("self_comment"),
    managerRating: integer("manager_rating"),
    managerNa: boolean("manager_na").notNull().default(false),
    managerComment: text("manager_comment"),
  },
  (t) => [uniqueIndex("review_answer_uidx").on(t.reviewId, t.criterionId)],
);

// The reviewers of a review besides the lead (review.reviewerUserId). Each rates every criterion on their own; the
// final score combines every reviewer's score by weight (review.leadWeight for the lead).
export const reviewReviewer = pgTable(
  "review_reviewer",
  {
    id: text("id").primaryKey(),
    reviewId: text("review_id").notNull().references(() => review.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id),
    weight: integer("weight").notNull().default(100),
    designation: text("designation"),
    summary: text("summary"),
    submittedAt: timestamp("submitted_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("review_reviewer_uidx").on(t.reviewId, t.userId), index("review_reviewer_user_idx").on(t.userId)],
);

export const reviewReviewerAnswer = pgTable(
  "review_reviewer_answer",
  {
    id: text("id").primaryKey(),
    reviewerId: text("reviewer_id").notNull().references(() => reviewReviewer.id, { onDelete: "cascade" }),
    criterionId: text("criterion_id").notNull(),
    rating: integer("rating"),
    na: boolean("na").notNull().default(false),
    comment: text("comment"),
  },
  (t) => [uniqueIndex("review_reviewer_answer_uidx").on(t.reviewerId, t.criterionId)],
);

/* =========================
   POST-DELIVERY ISSUES AND SUPPLIER CLAIMS
   A problem the customer reports after delivery is recorded as a customer issue (with the delivered units and
   evidence). Where a supplier is responsible, a supplier claim is raised for it, with a deadline worked out from
   that supplier's own terms. The receiving inspection records (packing list, goods receipt) are never changed by
   this: they stay as they were at receipt.
   Migration: drizzle/0089_post_delivery_issues.sql
========================= */
export const supplierClaimTerm = pgTable(
  "supplier_claim_term",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    supplierId: text("supplier_id").notNull().references(() => supplier.id, { onDelete: "cascade" }),
    situation: text("situation").notNull().default(""), // "" = any kind of problem without its own row
    windowDays: integer("window_days").notNull(),
    basis: text("basis").notNull().default("receipt"), // receipt | delivery
    notes: text("notes"),
    updatedBy: text("updated_by").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [uniqueIndex("supplier_claim_term_uidx").on(t.organizationId, t.supplierId, t.situation)],
);

export const postDeliveryCounter = pgTable(
  "post_delivery_counter",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    docType: text("doc_type").notNull(), // ci | sc
    year: integer("year").notNull(),
    lastNumber: integer("last_number").notNull().default(0),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("post_delivery_counter_uidx").on(t.organizationId, t.docType)],
);

export const customerIssue = pgTable(
  "customer_issue",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    issueNo: text("issue_no").notNull(),
    status: text("status").notNull().default("open"), // open | investigating | claim_raised | resolved | closed_no_claim | cancelled
    customerId: text("customer_id").references(() => customer.id, { onDelete: "set null" }),
    customerName: text("customer_name").notNull(),
    contactPerson: text("contact_person"),
    contactNo: text("contact_no"),
    deliveryOrderId: text("delivery_order_id").references(() => deliveryOrder.id, { onDelete: "set null" }),
    deliveryOrderNo: text("delivery_order_no"),
    deliveredAt: date("delivered_at"),
    reportedAt: date("reported_at").notNull(),
    reportedChannel: text("reported_channel"),
    situation: text("situation").notNull(),
    severity: text("severity").notNull().default("normal"), // normal | high | urgent
    safetyRelated: boolean("safety_related").notNull().default(false),
    summary: text("summary").notNull(),
    description: text("description"),
    customerResolution: text("customer_resolution"), // replacement | credit | repair | refund | none
    customerResolutionNotes: text("customer_resolution_notes"),
    resolvedAt: timestamp("resolved_at"),
    closedReason: text("closed_reason"),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("customer_issue_no_uidx").on(t.organizationId, t.issueNo),
    index("customer_issue_org_status_idx").on(t.organizationId, t.status),
  ],
);

export const customerIssueItem = pgTable(
  "customer_issue_item",
  {
    id: text("id").primaryKey(),
    issueId: text("issue_id").notNull().references(() => customerIssue.id, { onDelete: "cascade" }),
    rowNo: integer("row_no").notNull().default(0),
    productId: text("product_id"),
    productCode: text("product_code"),
    description: text("description"),
    qtyDelivered: text("qty_delivered"),
    qtyAffected: text("qty_affected").notNull().default("1"),
    uom: text("uom"),
    lotNo: text("lot_no"),
    serialNo: text("serial_no"),
    supplierId: text("supplier_id").references(() => supplier.id, { onDelete: "set null" }),
    supplierName: text("supplier_name"),
    poNo: text("po_no"),
    supplierDocRef: text("supplier_doc_ref"), // the supplier's own delivery order / invoice number
    goodsReceiptId: text("goods_receipt_id").references(() => goodsReceipt.id, { onDelete: "set null" }),
    grNo: text("gr_no"),
    packingListItemId: text("packing_list_item_id").references(() => packingListItem.id, { onDelete: "set null" }),
    receivedAt: date("received_at"), // when we received it from the supplier
    unitCost: text("unit_cost"),
    currency: text("currency"),
    unitStatus: text("unit_status").notNull().default("with_customer"), // with_customer | returned_to_us | quarantine | sent_to_supplier | replaced | credited | repaired | scrapped
    notes: text("notes"),
  },
  (t) => [index("customer_issue_item_issue_idx").on(t.issueId), index("customer_issue_item_supplier_idx").on(t.supplierId)],
);

export const customerIssueMedia = pgTable(
  "customer_issue_media",
  {
    id: text("id").primaryKey(),
    issueId: text("issue_id").notNull().references(() => customerIssue.id, { onDelete: "cascade" }),
    itemId: text("item_id").references(() => customerIssueItem.id, { onDelete: "set null" }),
    imageKey: text("image_key").notNull(),
    kind: text("kind").notNull().default("image"), // image | video
    filename: text("filename").notNull(),
    caption: text("caption"),
    uploadedBy: text("uploaded_by").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("customer_issue_media_issue_idx").on(t.issueId)],
);

export const supplierClaim = pgTable(
  "supplier_claim",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    claimNo: text("claim_no").notNull(),
    issueId: text("issue_id").notNull().references(() => customerIssue.id, { onDelete: "cascade" }),
    supplierId: text("supplier_id").notNull().references(() => supplier.id),
    supplierName: text("supplier_name").notNull(),
    status: text("status").notNull().default("draft"), // draft | sent | accepted | partial | rejected | closed | withdrawn
    situation: text("situation").notNull(),
    basis: text("basis"), // receipt | delivery | null when the supplier has no terms recorded
    basisDate: date("basis_date"),
    windowDays: integer("window_days"),
    deadlineDate: date("deadline_date"),
    deadlineOverridden: boolean("deadline_overridden").notNull().default(false),
    deadlineNote: text("deadline_note"),
    sentAt: timestamp("sent_at"),
    sentBy: text("sent_by").references(() => user.id),
    sentVia: text("sent_via"),
    sentLate: boolean("sent_late").notNull().default(false),
    requestedOutcome: text("requested_outcome"), // what we ask the supplier for: replacement | credit_note | repair | refund
    supplierRef: text("supplier_ref"), // the supplier's claim / RMA number
    followUpDate: date("follow_up_date"),
    followUpNotified: date("follow_up_notified"),
    respondedAt: timestamp("responded_at"),
    supplierResponse: text("supplier_response"),
    outcome: text("outcome"), // replacement | credit_note | repair | refund | goodwill | rejected
    outcomeNotes: text("outcome_notes"),
    creditAmount: text("credit_amount"),
    creditCurrency: text("credit_currency"),
    closedAt: timestamp("closed_at"),
    withdrawnReason: text("withdrawn_reason"),
    remindedLevel: integer("reminded_level").notNull().default(0),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("supplier_claim_no_uidx").on(t.organizationId, t.claimNo),
    index("supplier_claim_org_status_idx").on(t.organizationId, t.status),
    index("supplier_claim_issue_idx").on(t.issueId),
    index("supplier_claim_supplier_idx").on(t.supplierId),
  ],
);

export const supplierClaimItem = pgTable(
  "supplier_claim_item",
  {
    id: text("id").primaryKey(),
    claimId: text("claim_id").notNull().references(() => supplierClaim.id, { onDelete: "cascade" }),
    issueItemId: text("issue_item_id").notNull().references(() => customerIssueItem.id, { onDelete: "cascade" }),
    qtyClaimed: text("qty_claimed").notNull(),
    qtyAccepted: text("qty_accepted"),
  },
  (t) => [uniqueIndex("supplier_claim_item_uidx").on(t.claimId, t.issueItemId)],
);

export const postDeliveryEvent = pgTable(
  "post_delivery_event",
  {
    id: text("id").primaryKey(),
    issueId: text("issue_id").notNull().references(() => customerIssue.id, { onDelete: "cascade" }),
    claimId: text("claim_id").references(() => supplierClaim.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    message: text("message").notNull(),
    actorId: text("actor_id").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("post_delivery_event_issue_idx").on(t.issueId, t.createdAt)],
);

/* =========================
   INTERCOMPANY PRICING
   A PO from one of the owner's organizations to a sibling is priced by a method the user picks on the PO.
   When the user does not pick, the rule for the (seller, buyer) pair applies, else the seller's rule for any
   buyer, else the price typed on the PO (manual).
========================= */
export const intercompanyPricingRule = pgTable(
  "intercompany_pricing_rule",
  {
    id: text("id").primaryKey(),
    sellerOrganizationId: text("seller_organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    buyerOrganizationId: text("buyer_organization_id").references(() => organization.id, { onDelete: "cascade" }), // null = any buyer
    method: text("method").notNull(), // manual | selling_price | cost_plus | price_list
    marginPct: text("margin_pct"), // the margin (cost_plus) or the discount (cpo_less)
    // An exception for one supplier handled by the seller (null = the general rule): that supplier is priced by this rule instead
    supplierName: text("supplier_name"),
    supplierNameNormalized: text("supplier_name_normalized"), // lower(trim(supplierName))
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("intercompany_pricing_rule_scope_uidx").on(t.sellerOrganizationId, sql`COALESCE(${t.buyerOrganizationId}, '')`, sql`COALESCE(${t.supplierNameNormalized}, '')`),
  ],
);

export const intercompanyPrice = pgTable(
  "intercompany_price",
  {
    id: text("id").primaryKey(),
    sellerOrganizationId: text("seller_organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    productCode: text("product_code").notNull(),
    productCodeNormalized: text("product_code_normalized").notNull(), // lower(trim(productCode))
    unitPrice: text("unit_price").notNull(),
    currency: text("currency").notNull().default("MYR"),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [uniqueIndex("intercompany_price_seller_code_uidx").on(t.sellerOrganizationId, t.productCodeNormalized)],
);

export const restrictedSupplier = pgTable(
  "restricted_supplier",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    supplierName: text("supplier_name").notNull(), // as typed, for display
    supplierNameNormalized: text("supplier_name_normalized").notNull(), // lower(trim(supplierName)) — matching + uniqueness
    designatedOrganizationId: text("designated_organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // The date this organization takes over the supplier (null = from the beginning). Another rule for the same supplier
    // with a later date hands it to another organization from that date on.
    effectiveFrom: date("effective_from"),
    notes: text("notes"),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("restricted_supplier_owner_name_from_uidx").on(t.ownerUserId, t.supplierNameNormalized, sql`COALESCE(${t.effectiveFrom}, DATE '0001-01-01')`),
    index("restricted_supplier_owner_idx").on(t.ownerUserId),
  ],
);

/* ============================================================================================================================================================================================================================================
   SALES ORDER TABLE
=============================================================================================================================================================================================================================================== */

export const salesOrder = pgTable(
  "sales_order",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),

    soNo: text("so_no").notNull(), // e.g. BMS-SO-2025-0001

    // Source quotation (optional — SO can be created independently)
    quotationId: text("quotation_id").references(() => quotation.id),
    quotationNo: text("quotation_no"),
    linkedQuotations: json("linked_quotations").$type<{
      id: string;
      quotationNo: string;
      customerId?: string | null;
      customerSnapshot?: {
        title?: string;
        name: string;
        organizationName?: string;
        organizationAddress?: string;
        email?: string;
        contactNo?: string;
      } | null;
    }[]>(),

    // Customer
    customerId: text("customer_id").references(() => customer.id),
    customerSnapshot: json("customer_snapshot").$type<{
      title?: string;
      name: string;
      organizationName?: string;
      organizationAddress?: string;
      position?: string;
      department?: string;
      email?: string;
      contactNo?: string;
    }>(),

    // Supplier PDF quotation (stored in R2 private bucket supplier-quotation)
    supplierQuotationKey: text("supplier_quotation_key"),

    // Sales info
    salesPersonId: text("sales_person_id").references(() => user.id),
    salesPersonName: text("sales_person_name"),
    associateSalesPersons: json("associate_sales_persons").$type<{ id: string; name: string }[]>(),

    // Set groups
    sets: integer("sets").notNull().default(1),

    // Pricing
    subtotal: text("subtotal").notNull().default("0"),
    overallDiscountPct: text("overall_discount_pct").default("0"),
    overallDiscountAmt: text("overall_discount_amt").default("0"),
    sst: text("sst").default("0"),
    sstPct: text("sst_pct").default("0"),
    grandTotal: text("grand_total").notNull().default("0"),

    // Customer PO(s) that triggered this SO
    customerPoId: text("customer_po_id").references((): AnyPgColumn => customerPurchaseOrder.id), // primary (first) for backward compat
    customerPoNo: text("customer_po_no"),
    customerPoLinks: json("customer_po_links").$type<{ customerPoId: string; customerPoNo: string }[]>(),

    // Set only when this SO was auto-created because a sibling organization
    // (same owner) confirmed a PO against a supplier linked to this org —
    // see server/intercompany.ts. Traceability only: nothing here keeps this
    // SO in sync with that PO afterward, it's a one-shot creation. Also
    // doubles as the idempotency guard preventing a duplicate SO if that PO
    // is later recalled and reconfirmed.
    sourceOrganizationId: text("source_organization_id").references(() => organization.id, { onDelete: "set null" }),
    sourcePurchaseOrderId: text("source_purchase_order_id").references((): AnyPgColumn => purchaseOrder.id, { onDelete: "set null" }),

    notes: text("notes"),
    status: text("status").notNull().default("draft"), // pending-do | pending-pr | submitted | confirmed | fulfilled | cancelled

    deliveryDate: timestamp("delivery_date"),
    deliveryAddress: text("delivery_address"),

    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    // Document categories (document_category ids, this org's own): carried down the chain
    // quotation → customer PO → sales order → PR → supplier PO → DO → invoice (lib/document-category/inherit.ts)
    categoryIds: json("category_ids").$type<string[]>().default([]).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),

    submittedBy: text("submitted_by").references(() => user.id),
    submittedAt: timestamp("submitted_at"),

    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: timestamp("approved_at"),

    // Order type — standard commercial SO or pro-forma (samples, warranty, replacement)
    soType: text("so_type").notNull().default("standard"), // 'standard' | 'proforma'
    proformaReason: text("proforma_reason"), // 'sample' | 'warranty' | 'replacement' | null

    // Original SO reference — for warranty/replacement pro-forma only
    originalSoId: text("original_so_id").references((): AnyPgColumn => salesOrder.id),
    originalSoNo: text("original_so_no"),

    // Urgent PO-pending authorization — only relevant when soType = 'urgent'
    urgentAuthType: text("urgent_auth_type"),        // 'verbal' | 'email' | 'loi' | 'internal'
    urgentAuthBy: text("urgent_auth_by"),            // customer contact who gave approval
    urgentAuthDate: text("urgent_auth_date"),        // ISO date string of authorization
    urgentPoExpectedBy: text("urgent_po_expected_by"), // ISO date string — CPO deadline
    urgentAuthNotes: text("urgent_auth_notes"),      // free-text notes / reference

    // Stock reservation — set by warehouse after SO is confirmed
    stockReservationStatus: text("stock_reservation_status"), // null | 'reserved' | 'insufficient'
    stockReservedAt: timestamp("stock_reserved_at"),
    stockReservedBy: text("stock_reserved_by").references(() => user.id),

    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("sales_order_no_org_uidx").on(t.organizationId, t.soNo),
    index("sales_order_org_idx").on(t.organizationId),
  ],
);

export const salesOrderItem = pgTable(
  "sales_order_item",
  {
    id: text("id").primaryKey(),
    salesOrderId: text("sales_order_id")
      .notNull()
      .references(() => salesOrder.id, { onDelete: "cascade" }),

    rowNo: integer("row_no").notNull(),
    productId: text("product_id"),
    productCode: text("product_code"),
    description: text("description"),
    qty: text("qty").notNull().default("1"),
    uom: text("uom"),
    unitPrice: text("unit_price").default("0"),
    discountPct: text("discount_pct").default("0"),
    discountAmt: text("discount_amt").default("0"),
    totalPrice: text("total_price").default("0"),

    // Sell / rent
    lineType: text("line_type").notNull().default("sell"),
    rentalDuration: text("rental_duration"),
    rentalUnit: text("rental_unit"),

    // Resolved sourcing for this line: trading | oem. Inherited silently
    // from product.sourcingType when the product is fixed one way; chosen
    // explicitly when the product is "both" or has no catalog link. This is
    // what PR/PO creation reads — it never re-derives from product again.
    sourcingType: text("sourcing_type"),
    // OEM spec for this line — inherited from product.designBrandName/Code/
    // privateLabelCode, editable per order. Only meaningful when
    // sourcingType is "oem"; carries through to the supplier PO.
    designBrandName: text("design_brand_name"),
    designBrandCode: text("design_brand_code"),
    privateLabelCode: text("private_label_code"),
    // Provenance for designBrandName — "catalog" when auto-filled from a
    // design-code lookup, "user" once someone edits it directly. Mirrors
    // descriptionSource/codeSource below.
    designBrandSource: text("design_brand_source"),
    // Provenance for privateLabelCode (Emboss Code) — "auto" when filled
    // from the Code column on switching to OEM, "user" once edited directly.
    privateLabelSource: text("private_label_source"),

    // Set grouping
    setGroupId: text("set_group_id"),
    setGroupLabel: text("set_group_label"),
    setQty: text("set_qty"),
    // As written on the customer's PO: this line's description, and the set's main title
    cpoDescription: text("cpo_description"),
    setCpoTitle: text("set_cpo_title"),

    sourceQuotationId: text("source_quotation_id"),
    sourceCustomerPoId: text("source_customer_po_id"),
    sourceCustomerPoNo: text("source_customer_po_no"),
    // The customer this line is for (a CPO can combine several contacts of one organization); passed on to the PR and the PO
    customerId: text("customer_id"),
    customerOrganizationId: text("customer_organization_id"),
    customerName: text("customer_name"),
    customerOrganization: text("customer_organization"),
    descriptionSource: json("description_source").$type<Array<"quote" | "catalog" | "user" | "cpo" | "so">>(),
    codeSource: json("code_source").$type<Array<"cpo" | "quotation" | "user" | "so">>(),
    qtySource: json("qty_source").$type<Array<"cpo" | "quotation" | "user" | "so">>(),
    uomSource: text("uom_source"),
    unitPriceSource: text("unit_price_source"),
    discountSource: text("discount_source"),
    editedBy: text("edited_by"),
    soEditedBy: text("so_edited_by"),
    isAdditional: boolean("is_additional").notNull().default(false),
    // a substitute product: the code it is supplied in place of (lib/sales-order/substitute.ts)
    substitutedFromCode: text("substituted_from_code"),
    prExcluded: boolean("pr_excluded").notNull().default(false),
    approvalRejected: boolean("approval_rejected").notNull().default(false),
    approvalRejectedBy: text("approval_rejected_by"),
    approvalRejectedAt: timestamp("approval_rejected_at"),

    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("sales_order_item_so_idx").on(t.salesOrderId)],
);

export const salesOrderCounter = pgTable("sales_order_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const salesOrderRelations = relations(salesOrder, ({ one, many }) => ({
  organization: one(organization, {
    fields: [salesOrder.organizationId],
    references: [organization.id],
  }),
  quotation: one(quotation, {
    fields: [salesOrder.quotationId],
    references: [quotation.id],
  }),
  customerPo: one(customerPurchaseOrder, {
    fields: [salesOrder.customerPoId],
    references: [customerPurchaseOrder.id],
  }),
  customer: one(customer, {
    fields: [salesOrder.customerId],
    references: [customer.id],
  }),
  salesPerson: one(user, {
    fields: [salesOrder.salesPersonId],
    references: [user.id],
    relationName: "so_salesPerson",
  }),
  createdByUser: one(user, {
    fields: [salesOrder.createdBy],
    references: [user.id],
    relationName: "so_createdBy",
  }),
  submittedByUser: one(user, {
    fields: [salesOrder.submittedBy],
    references: [user.id],
    relationName: "so_submittedBy",
  }),
  approvedByUser: one(user, {
    fields: [salesOrder.approvedBy],
    references: [user.id],
    relationName: "so_approvedBy",
  }),
  items: many(salesOrderItem),
}));

export const salesOrderItemRelations = relations(salesOrderItem, ({ one }) => ({
  salesOrder: one(salesOrder, {
    fields: [salesOrderItem.salesOrderId],
    references: [salesOrder.id],
  }),
}));

/* ============================================================================================================================================================================================================================================
   CONSIGNMENT TABLES
=============================================================================================================================================================================================================================================== */

export const consignmentCounter = pgTable("consignment_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
});

export const consignment = pgTable(
  "consignment",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    consignmentNo: text("consignment_no").notNull(),
    soId: text("so_id").notNull().references(() => salesOrder.id),
    soNo: text("so_no").notNull(),
    customerId: text("customer_id").references(() => customer.id),
    customerSnapshot: json("customer_snapshot").$type<{
      title?: string; name: string; organizationName?: string;
      organizationAddress?: string; email?: string; contactNo?: string;
    }>(),
    sentDate: timestamp("sent_date"),
    expiryDate: timestamp("expiry_date"),
    notes: text("notes"),
    status: text("status").notNull().default("active"), // active | closed
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [index("consignment_org_idx").on(t.organizationId), index("consignment_so_idx").on(t.soId)],
);

export const consignmentItem = pgTable("consignment_item", {
  id: text("id").primaryKey(),
  consignmentId: text("consignment_id").notNull().references(() => consignment.id, { onDelete: "cascade" }),
  organizationId: text("organization_id").notNull(),
  productId: text("product_id").references(() => product.id),
  productCode: text("product_code"),
  description: text("description").notNull(),
  uom: text("uom"),
  unitPrice: text("unit_price").notNull().default("0"),
  qtySent: text("qty_sent").notNull().default("0"),
  qtyUsed: text("qty_used").notNull().default("0"),
  qtyReturned: text("qty_returned").notNull().default("0"),
});

export const consignmentUsage = pgTable("consignment_usage", {
  id: text("id").primaryKey(),
  consignmentId: text("consignment_id").notNull().references(() => consignment.id, { onDelete: "cascade" }),
  organizationId: text("organization_id").notNull(),
  usageDate: timestamp("usage_date").notNull(),
  type: text("type").notNull(), // "used" | "returned"
  notes: text("notes"),
  recordedBy: text("recorded_by").notNull().references(() => user.id),
  items: json("items").$type<{ consignmentItemId: string; qty: string }[]>().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const consignmentRelations = relations(consignment, ({ one, many }) => ({
  organization: one(organization, { fields: [consignment.organizationId], references: [organization.id] }),
  salesOrder: one(salesOrder, { fields: [consignment.soId], references: [salesOrder.id] }),
  customer: one(customer, { fields: [consignment.customerId], references: [customer.id] }),
  createdByUser: one(user, { fields: [consignment.createdBy], references: [user.id] }),
  items: many(consignmentItem),
  usages: many(consignmentUsage),
}));

export const consignmentItemRelations = relations(consignmentItem, ({ one }) => ({
  consignment: one(consignment, { fields: [consignmentItem.consignmentId], references: [consignment.id] }),
  product: one(product, { fields: [consignmentItem.productId], references: [product.id] }),
}));

export const consignmentUsageRelations = relations(consignmentUsage, ({ one }) => ({
  consignment: one(consignment, { fields: [consignmentUsage.consignmentId], references: [consignment.id] }),
  recordedByUser: one(user, { fields: [consignmentUsage.recordedBy], references: [user.id] }),
}));

/* ============================================================================================================================================================================================================================================
   CONSIGNMENT MODULE (model B) — one flow for agent (sibling company) and customer consignment.
   Consigned stock stays on the OWNER's books (stock_level.organization_id = owner); its location is a
   warehouse label (see lib/consignment/labels.ts). Only consumption transfers ownership and is billed.
   Design: "Consignment Module — Design" doc. The older consignment* tables above are superseded (empty).
=============================================================================================================================================================================================================================================== */

// One placement of stock with a consignee (header).
export const consignHeader = pgTable(
  "consign_header",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }), // owner
    consignmentNo: text("consignment_no").notNull(),
    consigneeType: text("consignee_type").notNull(), // "agent" (sibling company) | "customer" | "partner" (external agent)
    agentOrgId: text("agent_org_id").references(() => organization.id),
    partnerId: text("partner_id").references((): AnyPgColumn => consignPartner.id),
    agentRepId: text("agent_rep_id").references(() => user.id),
    customerId: text("customer_id").references(() => customer.id),
    customerOrgId: text("customer_org_id").references(() => customerOrganization.id),
    soId: text("so_id").references(() => salesOrder.id),
    sourceWarehouseLabel: text("source_warehouse_label").notNull(), // owner warehouse stock is sent from / returned to
    locationLabel: text("location_label").notNull(), // where the stock sits, on the owner's books
    status: text("status").notNull().default("open"), // "open" | "closed"
    sentDate: timestamp("sent_date").notNull(),
    reviewDate: timestamp("review_date"),
    notes: text("notes"),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    index("consign_header_org_idx").on(t.organizationId),
    index("consign_header_agent_idx").on(t.agentOrgId),
    index("consign_header_location_idx").on(t.organizationId, t.locationLabel),
    uniqueIndex("consign_header_no_uidx").on(t.organizationId, t.consignmentNo),
  ],
);

// Balance per product (+ lot, or a single serial unit) per consignment.
export const consignLine = pgTable(
  "consign_line",
  {
    id: text("id").primaryKey(),
    consignmentId: text("consignment_id").notNull().references(() => consignHeader.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull(), // owner
    productId: text("product_id").notNull().references(() => product.id),
    productCode: text("product_code").notNull(),
    description: text("description"),
    uom: text("uom"),
    lotNo: text("lot_no"),
    expiryDate: timestamp("expiry_date"),
    unitId: text("unit_id").references(() => assetUnit.id), // serial-tracked: one line per unit
    serialNo: text("serial_no"),
    unitCost: text("unit_cost"), // owner's cost at send time (for cost-plus transfer pricing)
    qtySent: text("qty_sent").notNull().default("0"),
    qtyConsumed: text("qty_consumed").notNull().default("0"),
    qtyReturned: text("qty_returned").notNull().default("0"),
    qtyAdjusted: text("qty_adjusted").notNull().default("0"),
    // Moved out by the agent to another of its locations (warehouse ⇄
    // specialist) — onto a linked consignment, still the owner's stock
    qtyMoved: text("qty_moved").notNull().default("0"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("consign_line_consignment_idx").on(t.consignmentId),
    index("consign_line_product_idx").on(t.organizationId, t.productId),
  ],
);

// Every Send / Consume / Return / Adjust — the audit trail and the source of settlement.
export const consignEvent = pgTable(
  "consign_event",
  {
    id: text("id").primaryKey(),
    consignmentId: text("consignment_id").notNull().references(() => consignHeader.id, { onDelete: "cascade" }),
    lineId: text("line_id").notNull().references(() => consignLine.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull(), // owner
    type: text("type").notNull(), // "send" | "consume" | "return" | "adjust" | "reverse" | "machine_use" | "rental"
    qty: text("qty").notNull(),
    eventDate: timestamp("event_date").notNull(),
    sourceType: text("source_type"), // consume: "CASE_DO" | "USAGE_REPORT"
    sourceId: text("source_id"),
    sourceNo: text("source_no"),
    reason: text("reason"), // adjust: lost | damaged | expired | count
    // Partner usage reports: the hospital it was used at (sales-agent model
    // invoices it) and the price actually charged, when reported
    endCustomerOrgId: text("end_customer_org_id").references(() => customerOrganization.id),
    endCustomerId: text("end_customer_id").references(() => customer.id),
    unitPrice: text("unit_price"),
    // machine_use / rental: what the owner charges for it, fixed when it is
    // recorded (later setting changes only affect later uses)
    chargePrice: text("charge_price"),
    purpose: text("purpose"), // machine_use: RENTAL | LOAN | DEMO
    billable: boolean("billable").notNull().default(false), // consume = true; adjust when charged to consignee
    settlementId: text("settlement_id"), // set once billed
    stockMovementId: text("stock_movement_id"),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("consign_event_consignment_idx").on(t.consignmentId),
    index("consign_event_unsettled_idx").on(t.organizationId, t.billable, t.settlementId),
    index("consign_event_source_idx").on(t.sourceType, t.sourceId),
  ],
);

// Per-company settings (the company whose users decide).
export const consignSetting = pgTable("consign_setting", {
  organizationId: text("organization_id").primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  // As an agent: which stock a Case DO uses first
  consumeOrder: text("consume_order").notNull().default("consigned_first"), // "consigned_first" | "own_first"
  // As an owner: how often consignment locations are counted
  countFrequency: text("count_frequency").notNull().default("monthly"), // "monthly" | "quarterly" | "none"
  updatedBy: text("updated_by").references(() => user.id),
  updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
});

// Per owner → agent pair settings (set by the owner company).
export const consignPairSetting = pgTable(
  "consign_pair_setting",
  {
    id: text("id").primaryKey(),
    ownerOrgId: text("owner_org_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    agentOrgId: text("agent_org_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    allowPassOn: boolean("allow_pass_on").notNull().default(false), // agent may place owner's stock at its customers
    settlementMode: text("settlement_mode").notNull().default("manual"), // "manual" | "auto"
    settlementFrequency: text("settlement_frequency").notNull().default("monthly"), // "monthly" | "per_use"
    priceMethod: text("price_method").notNull().default("cost_plus"), // "cost_plus" | "price_list" | "pct_of_sale"
    markupPct: text("markup_pct").notNull().default("0"),
    sharePct: text("share_pct").notNull().default("0"),
    fallbackMethod: text("fallback_method").notNull().default("cost_plus"), // for products not on the price list
    // Consigned machines (rental units) used on the agent's cases
    machineMethod: text("machine_method").notNull().default("free"), // "free" | "per_case" | "share_of_fee" | "monthly_rental"
    machineFee: text("machine_fee").notNull().default("0"),          // per case, or per month for monthly_rental
    machineSharePct: text("machine_share_pct").notNull().default("0"), // of the usage fee the agent charged
    updatedBy: text("updated_by").references(() => user.id),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [uniqueIndex("consign_pair_uidx").on(t.ownerOrgId, t.agentOrgId)],
);

// Fixed intercompany price list (price_method = "price_list").
export const consignPriceItem = pgTable(
  "consign_price_item",
  {
    id: text("id").primaryKey(),
    pairSettingId: text("pair_setting_id").notNull().references(() => consignPairSetting.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull().references(() => product.id, { onDelete: "cascade" }),
    price: text("price").notNull(),
  },
  (t) => [uniqueIndex("consign_price_item_uidx").on(t.pairSettingId, t.productId)],
);

// External agents (not one of the owner's companies). Each is either a
// DEALER (sell-through: the owner invoices the dealer at a dealer price when
// it reports usage) or a SALES AGENT (the owner invoices the hospital at the
// selling price and owes the agent a commission). Settings are per partner.
export const consignPartner = pgTable(
  "consign_partner",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }), // owner company
    name: text("name").notNull(),
    model: text("model").notNull(), // "dealer" | "sales_agent"
    contactPerson: text("contact_person"),
    phone: text("phone"),
    email: text("email"),
    address: text("address"),
    // Dealer pricing
    priceMethod: text("price_method").notNull().default("discount"), // "discount" | "price_list" | "cost_plus"
    discountPct: text("discount_pct").notNull().default("0"), // off the selling price
    markupPct: text("markup_pct").notNull().default("0"),     // on cost
    // Sales-agent commission
    commissionPct: text("commission_pct").notNull().default("0"), // of the hospital invoice amount
    // Consigned machines (rental units). Dealer: "free" | "per_case" |
    // "share_of_fee" | "monthly_rental". Sales agent: "free" | "hospital_fee"
    // (owner invoices the hospital the per-case fee; commission optional)
    machineMethod: text("machine_method").notNull().default("free"),
    machineFee: text("machine_fee").notNull().default("0"),
    machineSharePct: text("machine_share_pct").notNull().default("0"),
    machineCommission: boolean("machine_commission").notNull().default(true),
    settlementMode: text("settlement_mode").notNull().default("manual"), // "manual" | "auto"
    settlementFrequency: text("settlement_frequency").notNull().default("monthly"), // "monthly" | "per_use"
    customerId: text("customer_id").references(() => customer.id), // dealer is invoiced as this customer
    supplierId: text("supplier_id").references(() => supplier.id),  // sales agent is owed commission as this supplier
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    index("consign_partner_org_idx").on(t.organizationId),
    uniqueIndex("consign_partner_name_uidx").on(t.organizationId, t.name),
  ],
);

// Dealer price list (partner price_method = "price_list").
export const consignPartnerPriceItem = pgTable(
  "consign_partner_price_item",
  {
    id: text("id").primaryKey(),
    partnerId: text("partner_id").notNull().references(() => consignPartner.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull().references(() => product.id, { onDelete: "cascade" }),
    price: text("price").notNull(),
  },
  (t) => [uniqueIndex("consign_partner_price_uidx").on(t.partnerId, t.productId)],
);

export const consignCounter = pgTable("consign_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
});

// A billing run: intercompany invoice + PO (agent) or customer invoice.
export const consignSettlement = pgTable(
  "consign_settlement",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }), // owner
    consigneeType: text("consignee_type").notNull(),
    agentOrgId: text("agent_org_id").references(() => organization.id),
    customerId: text("customer_id").references(() => customer.id),
    partnerId: text("partner_id").references((): AnyPgColumn => consignPartner.id),
    commissionTotal: text("commission_total"), // sales-agent model
    invoiceIds: json("invoice_ids").$type<string[]>(), // sales-agent model: one invoice per hospital
    periodFrom: timestamp("period_from"),
    periodTo: timestamp("period_to"),
    invoiceId: text("invoice_id"),
    purchaseOrderId: text("purchase_order_id"),
    total: text("total").notNull().default("0"),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("consign_settlement_org_idx").on(t.organizationId)],
);

/* ============================================================================================================================================================================================================================================
   PURCHASE ORDER TABLE
=============================================================================================================================================================================================================================================== */

export const purchaseOrder = pgTable(
  "purchase_order",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),

    prNo: text("pr_no"),            // e.g. BMS-PR-2026-0001 — set at creation (null for legacy records)
    poNo: text("po_no"),            // e.g. BMS-PO-2026-0001 — set at approval (null in PR phase)

    // Link to source PR (new purchaseRequisition system — no FK to avoid circular dep)
    purchaseRequisitionId: text("purchase_requisition_id"),

    // Linked SO (optional — inherited from PR when converting, or set directly)
    salesOrderId: text("sales_order_id").references(() => salesOrder.id),

    // Supplier
    supplierId: text("supplier_id").references(() => supplier.id),
    supplierSnapshot: json("supplier_snapshot").$type<{
      name: string;
      registrationNo?: string;
      address?: string;
      contactPerson?: string;
      contactNo?: string;
      email?: string;
    }>(),

    // Supplier PDF quotation (stored in R2 private bucket supplier-quotation)
    supplierQuotationKey: text("supplier_quotation_key"),

    // Set only for an auto-raised intercompany PO (see
    // maybeCreateIntercompanyPoForCaseInvoice in server/purchase-order.ts) —
    // the Case DO invoice that generated it, both for traceability (click
    // through from the PO back to the case) and as the idempotency guard
    // that stops the same invoice from ever generating this PO twice.
    // onDelete: "set null" since deleting the invoice shouldn't be blocked
    // by, or cascade into deleting, a PO that's since been acted on.
    sourceInvoiceId: text("source_invoice_id").references((): AnyPgColumn => invoice.id, { onDelete: "set null" }),

    // Pricing
    // the supplier's discount on the whole PO, in percent, after the lines' own; the subtotal is net of both
    discountPct: text("discount_pct").default("0"),
    // or a fixed amount instead (0112): off this line / off the whole document, in its currency
    discountAmt: text("discount_amt").default("0"),
    subtotal: text("subtotal").notNull().default("0"),
    sst: text("sst").default("0"),
    sstPct: text("sst_pct").default("0"),
    grandTotal: text("grand_total").notNull().default("0"),

    notes: text("notes"),
    currency: text("currency").notNull().default("MYR"),
    // Intercompany pricing used when the supplier is a sibling organization (see lib/intercompany/pricing.ts)
    pricingMethod: text("pricing_method"), // manual | selling_price | cost_plus | price_list
    pricingMarginPct: text("pricing_margin_pct"),
    // Profit: expenses besides the goods, in MYR, and the rate the PO's foreign currency is converted at ({"USD":"4.70"})
    miscExpenses: json("misc_expenses").$type<{ description: string; amount: string; productCode?: string | null }[]>(),
    exchangeRates: json("exchange_rates").$type<Record<string, string>>(),
    poDate: date("po_date"), // the date the PO is made out (may be before the day it was entered); null = the creation date
    originalSupplierName: text("original_supplier_name"), // the supplier this PO was really for, when it was routed to a sibling organization
    status: text("status").notNull().default("draft"), // draft | submitted | confirmed | fulfilled | cancelled

    expectedDeliveryDate: timestamp("expected_delivery_date"),
    deliveryAddress: text("delivery_address"),

    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: timestamp("approved_at"),
    // Document categories (document_category ids, this org's own): carried down the chain
    // quotation → customer PO → sales order → PR → supplier PO → DO → invoice (lib/document-category/inherit.ts)
    categoryIds: json("category_ids").$type<string[]>().default([]).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("purchase_order_no_org_uidx").on(t.organizationId, t.poNo),
    uniqueIndex("purchase_order_pr_no_org_uidx").on(t.organizationId, t.prNo),
    index("purchase_order_org_idx").on(t.organizationId),
  ],
);

export const purchaseOrderItem = pgTable(
  "purchase_order_item",
  {
    id: text("id").primaryKey(),
    purchaseOrderId: text("purchase_order_id")
      .notNull()
      .references(() => purchaseOrder.id, { onDelete: "cascade" }),

    rowNo: integer("row_no").notNull(),
    // a line made from a requisition: that line's number there (rowNo is the PO's own 1, 2, 3 …)
    prRowNo: integer("pr_row_no"),
    productId: text("product_id"),
    productCode: text("product_code"),
    description: text("description"),
    qty: text("qty").notNull().default("1"),
    uom: text("uom"),
    unitPrice: text("unit_price").default("0"),
    currency: text("currency").default("MYR"),
    // the supplier's discount on this line, in percent: the line's total is its price × quantity less this
    discountPct: text("discount_pct").default("0"),
    // or a fixed amount instead (0112): off this line / off the whole document, in its currency
    discountAmt: text("discount_amt").default("0"),
    totalPrice: text("total_price").default("0"),

    imageKey: text("image_key"), // optional R2 key for product image

    // Provenance for the description field itself — "product" when pulled
    // from the matched product's catalog description, "pr" when carried over
    // from the source purchase requisition line unedited. editedBy is set to
    // whoever last hand-typed the description directly; isAdditional flags a
    // line added on top of what a converted PR originally specified. Mirrors
    // the identical trio on purchaseRequisitionItem.
    descriptionSource: text("description_source"),
    isAdditional: boolean("is_additional").notNull().default(false),
    editedBy: text("edited_by"),

    setGroupId: text("set_group_id"),
    setGroupLabel: text("set_group_label"),
    setQty: text("set_qty"),

    // End-customer this line is ultimately destined for (e.g. a drop-ship
    // OEM order allocated per hospital/doctor) — optional, set by picking a
    // real customer record AND, since one customer can belong to several
    // customerOrganizations, which specific one applies to this line.
    // customerName/customerOrganization are a denormalized snapshot of both
    // taken at pick time, so display doesn't need a join and stays stable
    // even if the customer's org memberships change later.
    customerId: text("customer_id").references(() => customer.id),
    customerOrganizationId: text("customer_organization_id").references(() => customerOrganization.id),
    customerName: text("customer_name"),
    customerOrganization: text("customer_organization"),
    customerPoNo: text("customer_po_no"),
    sourceCustomerPoId: text("source_customer_po_id"), // the CPO behind customerPoNo (lib/trace/item-customer.ts)

    // Sourcing: trading | oem — mirrors product.sourcingType /
    // salesOrderItem.sourcingType. Resolved once at line-creation time from
    // the matched product (silently inherited when the product is fixed one
    // way; left null for an explicit pick when the product is "both" or
    // unmatched) — never re-derived from the product afterwards.
    sourcingType: text("sourcing_type"),
    // OEM / private-label spec for this line — inherited from
    // product.designBrandName/Code/privateLabelCode, editable per order.
    // Only meaningful when sourcingType is "oem".
    designBrandName: text("design_brand_name"),
    designBrandCode: text("design_brand_code"),
    privateLabelCode: text("private_label_code"),
    // Provenance — "catalog" when auto-filled from the matched product,
    // "user" once edited directly. privateLabelSource also takes "auto" when
    // filled from the Code column on switching to OEM with no catalog match.
    designBrandSource: text("design_brand_source"),
    privateLabelSource: text("private_label_source"),
    // Who last hand-typed any of designBrandName/designBrandCode/
    // privateLabelCode on this line — one shared field since the three are
    // always edited together as a set, mirroring the dedicated editedBy
    // that description already has.
    oemEditedBy: text("oem_edited_by"),

    createdAt: timestamp("created_at").defaultNow().notNull(),

    // A short-shipped line normally self-resolves once a follow-up shipment
    // tops it up — the remaining-to-pack math already handles that
    // automatically. This is the manual override for the two ways it
    // DOESN'T self-resolve: "resolved" (the replacement showed up through
    // some means outside a formal packing list — a manual attestation, same
    // trust level as resolving a return/repair) or "written_off" (a
    // deliberate decision to stop chasing it — supplier dispute, accepting
    // the loss). Either one stops the item from appearing as remaining-to-
    // pack and drops it off the outstanding-issues monitoring list.
    shortfallClosedStatus: text("shortfall_closed_status"), // "resolved" | "written_off" | null
    shortfallClosedBy: text("shortfall_closed_by").references(() => user.id),
    shortfallClosedAt: timestamp("shortfall_closed_at"),
  },
  (t) => [index("purchase_order_item_po_idx").on(t.purchaseOrderId)],
);

export const purchaseOrderCounter = pgTable("purchase_order_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

// Separate sequence from purchaseOrderCounter on purpose — intercompany POs
// (auto-raised against a sibling org for stock a Case DO consumed, e.g. the
// Laser-category 70/30 split between Affirma and Smart Innosys) must never
// share numbers with regular supplier POs, so the two are trivially
// distinguishable at a glance (see DocType "icpo" in lib/document-numbering.ts).
export const intercompanyPurchaseOrderCounter = pgTable("intercompany_purchase_order_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const purchaseRequisitionCounter = pgTable("purchase_requisition_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const purchaseRequisition = pgTable(
  "purchase_requisition",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    prNo: text("pr_no").notNull(),
    salesOrderId: text("sales_order_id").references(() => salesOrder.id),
    salesOrderNo: text("sales_order_no"),
    // Which CPO within the SO this PR covers (null = covers the whole SO)
    customerPoId: text("customer_po_id"),
    customerPoNo: text("customer_po_no"),
    status: text("status").notNull().default("draft"),
    // draft | submitted | approved | partially_ordered | ordered | cancelled
    prType: text("pr_type").notNull().default("customer_order"),
    // customer_order | replenishment | sample_demo
    samplePurpose: text("sample_purpose"),
    notes: text("notes"),
    deliveryDate: timestamp("delivery_date"),
    deliveryAddress: text("delivery_address"),
    deliveryAddressType: text("delivery_address_type"), // customer | warehouse | custom
    requestedBy: text("requested_by").notNull().references(() => user.id),
    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: timestamp("approved_at"),
    // Document categories (document_category ids, this org's own): carried down the chain
    // quotation → customer PO → sales order → PR → supplier PO → DO → invoice (lib/document-category/inherit.ts)
    categoryIds: json("category_ids").$type<string[]>().default([]).notNull(),
    // profit calculation (lib/procurement/profit.ts): expenses in MYR, and 1 <currency> = <rate> MYR
    // the supplier's discount on the whole requisition, in percent, after the lines' own
    discountPct: text("discount_pct").default("0"),
    // or a fixed amount instead (0112): off this line / off the whole document, in its currency
    discountAmt: text("discount_amt").default("0"),
    miscExpenses: json("misc_expenses").$type<{ description: string; amount: string; productCode?: string | null }[]>(),
    exchangeRates: json("exchange_rates").$type<Record<string, string>>(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("purchase_requisition_no_org_uidx").on(t.organizationId, t.prNo),
    index("purchase_requisition_org_idx").on(t.organizationId),
  ],
);

export const purchaseRequisitionItem = pgTable(
  "purchase_requisition_item",
  {
    id: text("id").primaryKey(),
    purchaseRequisitionId: text("purchase_requisition_id").notNull().references(() => purchaseRequisition.id, { onDelete: "cascade" }),
    rowNo: integer("row_no").notNull(),
    productId: text("product_id"),
    productCode: text("product_code"),
    description: text("description"),
    qty: text("qty").notNull().default("1"),
    uom: text("uom"),
    estimatedUnitCost: text("estimated_unit_cost").default("0"),
    currency: text("currency").notNull().default("MYR"),
    // the supplier's discount on this line, in percent: the cost to buy is the unit cost less this (see lib/procurement/supplier-discount.ts)
    discountPct: text("discount_pct").default("0"),
    // or a fixed amount instead (0112): off this line / off the whole document, in its currency
    discountAmt: text("discount_amt").default("0"),
    totalEstimatedCost: text("total_estimated_cost").default("0"),
    preferredSupplierId: text("preferred_supplier_id"),
    preferredSupplierName: text("preferred_supplier_name"),
    purchaseOrderId: text("purchase_order_id"),
    purchaseOrderNo: text("purchase_order_no"),
    imageKey: text("image_key"),
    descriptionSource: text("description_source"),
    isAdditional: boolean("is_additional").notNull().default(false),
    editedBy: text("edited_by"),
    cpoNo: text("cpo_no"),
    customerName: text("customer_name"),
    customerOrganization: text("customer_organization"),
    // ids behind cpoNo / customerName / customerOrganization (lib/trace/item-customer.ts)
    sourceCustomerPoId: text("source_customer_po_id"),
    customerId: text("customer_id"),
    customerOrganizationId: text("customer_organization_id"),
    setGroupId: text("set_group_id"),
    setGroupLabel: text("set_group_label"),
    setQty: text("set_qty"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("purchase_requisition_item_pr_idx").on(t.purchaseRequisitionId)],
);

export const goodsReceiptCounter = pgTable("goods_receipt_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const goodsReceipt = pgTable(
  "goods_receipt",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    grNo: text("gr_no").notNull(),
    purchaseOrderId: text("purchase_order_id")
      .notNull()
      .references(() => purchaseOrder.id, { onDelete: "cascade" }),
    // Set when this GR was generated by completing inspection on a packing
    // list — a packing list spanning several POs produces one GR per PO,
    // all sharing this same packingListId.
    packingListId: text("packing_list_id").references(() => packingList.id),
    receivedDate: timestamp("received_date").notNull(),
    receivedBy: text("received_by")
      .notNull()
      .references(() => user.id),
    notes: text("notes"),
    // "confirmed" | "recalled" — recall reverses the stock-in movement (and
    // the PO's auto-fulfilled status, and reopens the source packing list
    // for correction) but keeps this row as an audit trail; only a recalled
    // GR can then be hard-deleted. Owner-only, see requireOwner below.
    status: text("status").notNull().default("confirmed"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("goods_receipt_no_org_uidx").on(t.organizationId, t.grNo),
    index("goods_receipt_po_idx").on(t.purchaseOrderId),
  ],
);

export const goodsReceiptItem = pgTable(
  "goods_receipt_item",
  {
    id: text("id").primaryKey(),
    goodsReceiptId: text("goods_receipt_id")
      .notNull()
      .references(() => goodsReceipt.id, { onDelete: "cascade" }),
    purchaseOrderItemId: text("purchase_order_item_id").references(() => purchaseOrderItem.id),
    productId: text("product_id"),
    productCode: text("product_code"),
    description: text("description"),
    qtyOrdered: text("qty_ordered").notNull().default("0"),
    qtyReceived: text("qty_received").notNull().default("0"),
    uom: text("uom"),
    unitPrice: text("unit_price").default("0"),
    currency: text("currency").default("MYR"),
    notes: text("notes"),

    // Inspection outcome — set only when this GR came from completing a
    // packing list; left null for the plain direct-PO receiving flow, which
    // has no inspection step. A received line splits into up to three
    // buckets: qtyGood (accepted, feeds stock), qtyReturn (goes back to the
    // supplier), qtyRepair (fixed in-house) — a single line can be mixed
    // across all three. Return and repair are tracked independently since a
    // line can need both at once.
    packingListItemId: text("packing_list_item_id").references(() => packingListItem.id),
    qtyGood: text("qty_good"),
    qtyReturn: text("qty_return"),
    qtyRepair: text("qty_repair"),
    returnStatus: text("return_status"), // "pending" | "resolved" — only set when qtyReturn > 0
    returnNotes: text("return_notes"),
    // Physical hand-back to the supplier, tracked apart from settlement:
    // pending + no shippedAt = still in the warehouse, pending + shippedAt =
    // on its way / with the supplier awaiting make-good, resolved = settled.
    returnShippedAt: timestamp("return_shipped_at"),
    returnShippedBy: text("return_shipped_by").references(() => user.id),
    returnShipRef: text("return_ship_ref"),
    // Inspector's remark on stock that was still accepted (from the packing list inspection)
    acceptNotes: text("accept_notes"),
    // Who marked the return resolved and when — set only on the
    // pending -> resolved transition, independent of the repair side below.
    returnResolvedBy: text("return_resolved_by").references(() => user.id),
    returnResolvedAt: timestamp("return_resolved_at"),
    // How the return was actually settled — set together with
    // returnResolvedBy/At on the same pending -> resolved transition.
    // "replacement" points at the packing list that carried the make-good
    // shipment (supplier may send it before or after the physical return
    // goes back, so this is recorded manually rather than inferred); the
    // other reasons don't have a shipment to point at, just notes.
    // onDelete: "set null" — this is an audit pointer, not a hard
    // dependency: deleting the referenced (often still-uninspected) packing
    // list must never block deleting it just because an unrelated return
    // once cited it as the replacement. The resolution itself, and its
    // notes, survive; only the dangling link clears.
    returnResolutionType: text("return_resolution_type"), // "replacement" | "credited" | "written_off" | "other"
    returnResolutionPackingListId: text("return_resolution_packing_list_id").references((): AnyPgColumn => packingList.id, { onDelete: "set null" }),
    returnResolutionNotes: text("return_resolution_notes"),
    repairStatus: text("repair_status"), // "pending" | "resolved" — only set when qtyRepair > 0
    repairNotes: text("repair_notes"),
    repairResolvedBy: text("repair_resolved_by").references(() => user.id),
    repairResolvedAt: timestamp("repair_resolved_at"),
    inspectedBy: text("inspected_by").references(() => user.id),
    inspectedAt: timestamp("inspected_at"),
  },
  (t) => [index("gr_item_gr_idx").on(t.goodsReceiptId)],
);

// ── Packing List ─────────────────────────────────────────────────────────────
// A pre-receipt manifest: what a supplier says they're shipping, created
// before goods physically arrive. Unlike a Goods Receipt (always exactly one
// PO), a single packing list can bundle items from several confirmed POs for
// the same supplier, or only a partial quantity of one PO's items — matching
// how a real supplier shipment doesn't always map 1:1 to a PO. Completing
// inspection on a packing list (see goodsReceiptItem above) produces one
// Goods Receipt per distinct PO among its items.

export const packingListCounter = pgTable("packing_list_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const packingList = pgTable(
  "packing_list",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    packingListNo: text("packing_list_no").notNull(),
    supplierId: text("supplier_id")
      .notNull()
      .references(() => supplier.id),
    supplierSnapshot: json("supplier_snapshot").$type<{
      name: string;
      registrationNo?: string;
      address?: string;
      contactPerson?: string;
      contactNo?: string;
      email?: string;
    }>(),
    supplierRefNo: text("supplier_ref_no"), // the packing list no. the supplier themselves printed, if any
    expectedDate: timestamp("expected_date"),
    status: text("status").notNull().default("pending"), // pending | completed | cancelled
    notes: text("notes"),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [uniqueIndex("packing_list_no_org_uidx").on(t.organizationId, t.packingListNo)],
);

export const packingListItem = pgTable(
  "packing_list_item",
  {
    id: text("id").primaryKey(),
    packingListId: text("packing_list_id")
      .notNull()
      .references(() => packingList.id, { onDelete: "cascade" }),
    // Display order — without this, row order isn't guaranteed to survive
    // repeated UPDATEs (autosaving inspection drafts touches every row) since
    // Postgres doesn't promise scan order absent an explicit ORDER BY.
    rowNo: integer("row_no").notNull().default(0),
    purchaseOrderId: text("purchase_order_id")
      .notNull()
      .references(() => purchaseOrder.id),
    purchaseOrderItemId: text("purchase_order_item_id")
      .notNull()
      .references(() => purchaseOrderItem.id),
    productId: text("product_id"),
    productCode: text("product_code"),
    description: text("description"),
    qtyExpected: text("qty_expected").notNull().default("0"),
    uom: text("uom"),
    unitPrice: text("unit_price").default("0"),
    currency: text("currency").default("MYR"),

    // Snapshot of the source PO item's OEM/identification detail — a packing
    // list is a logistics document, not a commercial one, so pricing above
    // is carried through for internal reference only and never displayed;
    // these fields are what actually helps someone identify the physical
    // item, matching what the PO itself shows.
    sourcingType: text("sourcing_type"),
    designBrandName: text("design_brand_name"),
    designBrandCode: text("design_brand_code"),
    privateLabelCode: text("private_label_code"),
    // <company code>-<YY><packing list no>-<PO no>-<PO line>, e.g. 01-260005-052-24: set once when the goods are received (lib/lot-no.ts)
    lotNo: text("lot_no"),
    imageKey: text("image_key"),
    // Provenance — same meaning as on purchaseOrderItem, carried through so
    // the same badges ("from catalogue", "{username} edited SPO", etc.) can
    // render identically here.
    designBrandSource: text("design_brand_source"),
    privateLabelSource: text("private_label_source"),
    descriptionSource: text("description_source"),
    isAdditional: boolean("is_additional").notNull().default(false),
    editedBy: text("edited_by"),
    oemEditedBy: text("oem_edited_by"),

    // Set/group tag and end-customer allocation — also inherited verbatim.
    setGroupId: text("set_group_id"),
    setGroupLabel: text("set_group_label"),
    customerId: text("customer_id").references(() => customer.id),
    customerOrganizationId: text("customer_organization_id").references(() => customerOrganization.id),
    customerName: text("customer_name"),
    customerOrganization: text("customer_organization"),
    customerPoNo: text("customer_po_no"),
    sourceCustomerPoId: text("source_customer_po_id"), // the CPO behind customerPoNo (lib/trace/item-customer.ts)

    // In-progress inspection state, autosaved line-by-line as soon as
    // someone edits it — this IS the draft; there's no separate draft
    // record. Lets several people inspect different lines of the same
    // packing list at once with zero conflict (each line saves
    // independently), and completePackingListInspection reads these back
    // when finalizing instead of taking a bulk submission. Null = untouched,
    // finalize falls back to qtyExpected / fully accepted.
    draftQtyReceived: text("draft_qty_received"),
    draftQtyReturn: text("draft_qty_return"),
    draftQtyRepair: text("draft_qty_repair"),
    draftReturnNotes: text("draft_return_notes"),
    draftRepairNotes: text("draft_repair_notes"),
    // A remark on stock that is still ACCEPTED (not returned/repaired) — with
    // optional photos/videos filed under inspection_photo category "accept"
    draftAcceptNotes: text("draft_accept_notes"),
    draftInspectedBy: text("draft_inspected_by").references(() => user.id),
    draftInspectedAt: timestamp("draft_inspected_at"),

    // Per-item approval stage — a second person (packing-list:approve) signs
    // off on the inspector's draft numbers before the packing list can be
    // completed into a Goods Receipt. Null until the line is first inspected;
    // any further edit to the draft above resets this back to "pending" since
    // the numbers being approved just changed. completePackingListInspection
    // refuses to run while any line isn't "approved".
    draftApprovalStatus: text("draft_approval_status"), // "pending" | "approved" | "rejected" | null
    draftApprovalNotes: text("draft_approval_notes"),
    draftApprovedBy: text("draft_approved_by").references(() => user.id),
    draftApprovedAt: timestamp("draft_approved_at"),

    // Set when an approved "remove" amendment took this line off a completed
    // packing list. The row is kept (photos, audit, history) but everything
    // else — inspection, receipts, reservations, printouts — ignores it.
    removedAt: timestamp("removed_at"),
    removedBy: text("removed_by").references(() => user.id),
    removedReason: text("removed_reason"),
  },
  (t) => [index("packing_list_item_pl_idx").on(t.packingListId)],
);

export const packingListRelations = relations(packingList, ({ one, many }) => ({
  organization: one(organization, { fields: [packingList.organizationId], references: [organization.id] }),
  supplier: one(supplier, { fields: [packingList.supplierId], references: [supplier.id] }),
  createdByUser: one(user, { fields: [packingList.createdBy], references: [user.id] }),
  items: many(packingListItem),
  goodsReceipts: many(goodsReceipt),
}));

export const packingListItemRelations = relations(packingListItem, ({ one, many }) => ({
  packingList: one(packingList, { fields: [packingListItem.packingListId], references: [packingList.id] }),
  purchaseOrder: one(purchaseOrder, { fields: [packingListItem.purchaseOrderId], references: [purchaseOrder.id] }),
  purchaseOrderItem: one(purchaseOrderItem, { fields: [packingListItem.purchaseOrderItemId], references: [purchaseOrderItem.id] }),
  inspectionPhotos: many(inspectionPhoto),
}));

// Photos attached to a packing-list line during inspection — a real 1:many
// table rather than a JSON array column, so two people photographing the
// same line at the same time each just INSERT their own row (atomic,
// additive) instead of racing a read-modify-write on a shared array. Stays
// attached to the packingListItem permanently — goodsReceiptItem already
// links back to it via packingListItemId, so there's no need to duplicate
// these onto the GR side once inspection completes.
export const inspectionPhoto = pgTable(
  "inspection_photo",
  {
    id: text("id").primaryKey(),
    packingListItemId: text("packing_list_item_id")
      .notNull()
      .references(() => packingListItem.id, { onDelete: "cascade" }),
    imageKey: text("image_key").notNull(),
    // Which outcome this photo is evidence for — a line can be split across
    // both a return and a repair at once, so photos must say which is which
    // rather than sitting in one undifferentiated pile.
    category: text("category").notNull(), // "return" | "repair" | "accept" (accepted with a remark)
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // Set when the photo was attached to a change request on a completed
    // packing list (drizzle/0060). It only counts as the line's evidence
    // once that request is approved; null = taken during inspection.
    amendmentId: text("amendment_id").references((): AnyPgColumn => packingListAmendment.id, { onDelete: "cascade" }),
  },
  (t) => [index("inspection_photo_item_idx").on(t.packingListItemId), index("inspection_photo_amendment_idx").on(t.amendmentId)],
);

export const inspectionPhotoRelations = relations(inspectionPhoto, ({ one }) => ({
  packingListItem: one(packingListItem, { fields: [inspectionPhoto.packingListItemId], references: [packingListItem.id] }),
  uploadedByUser: one(user, { fields: [inspectionPhoto.uploadedBy], references: [user.id] }),
}));

export const goodsReceiptRelations = relations(goodsReceipt, ({ one, many }) => ({
  organization: one(organization, { fields: [goodsReceipt.organizationId], references: [organization.id] }),
  purchaseOrder: one(purchaseOrder, { fields: [goodsReceipt.purchaseOrderId], references: [purchaseOrder.id] }),
  packingList: one(packingList, { fields: [goodsReceipt.packingListId], references: [packingList.id] }),
  receivedByUser: one(user, { fields: [goodsReceipt.receivedBy], references: [user.id] }),
  items: many(goodsReceiptItem),
}));

export const goodsReceiptItemRelations = relations(goodsReceiptItem, ({ one }) => ({
  goodsReceipt: one(goodsReceipt, { fields: [goodsReceiptItem.goodsReceiptId], references: [goodsReceipt.id] }),
  purchaseOrderItem: one(purchaseOrderItem, { fields: [goodsReceiptItem.purchaseOrderItemId], references: [purchaseOrderItem.id] }),
  packingListItem: one(packingListItem, { fields: [goodsReceiptItem.packingListItemId], references: [packingListItem.id] }),
  inspectedByUser: one(user, { fields: [goodsReceiptItem.inspectedBy], references: [user.id] }),
}));

export const purchaseOrderRelations = relations(purchaseOrder, ({ one, many }) => ({
  organization: one(organization, {
    fields: [purchaseOrder.organizationId],
    references: [organization.id],
  }),
  salesOrder: one(salesOrder, {
    fields: [purchaseOrder.salesOrderId],
    references: [salesOrder.id],
  }),
  supplier: one(supplier, {
    fields: [purchaseOrder.supplierId],
    references: [supplier.id],
  }),
  createdByUser: one(user, {
    fields: [purchaseOrder.createdBy],
    references: [user.id],
  }),
  items: many(purchaseOrderItem),
  customerPos: many(purchaseOrderCustomerPo),
  goodsReceipts: many(goodsReceipt),
}));

export const purchaseOrderItemRelations = relations(purchaseOrderItem, ({ one }) => ({
  purchaseOrder: one(purchaseOrder, {
    fields: [purchaseOrderItem.purchaseOrderId],
    references: [purchaseOrder.id],
  }),
}));

/*
   DOCUMENT AMENDMENT
   One row per revision of a customer PO, sales order or supplier PO that was amended after it
   was confirmed (Rev 1, Rev 2, …): why, what changed, by whom. The latest revision is the
   document's revision number (0 when it has none). See lib/amendment/customer-po.ts.
*/
export const documentAmendment = pgTable(
  "document_amendment",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    docType: text("doc_type").notNull(), // "cpo" | "so" | "po" | "pr"
    docId: text("doc_id").notNull(),
    docNo: text("doc_no"),
    revision: integer("revision").notNull(),
    reason: text("reason").notNull(),
    // the customer PO amendment this came from (the same id on its SO and supplier PO rows)
    sourceAmendmentId: text("source_amendment_id"),
    // summary: what changed, in words; before: the whole document as it was before this revision
    // (its header and lines), to view, compare and print old versions (none on the first amendments)
    changes: json("changes").$type<{ summary: string[]; before?: { doc: Record<string, unknown>; items: Record<string, unknown>[] }; kind?: "recall"; pending?: boolean }>().notNull(),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("document_amendment_doc_idx").on(t.docType, t.docId)],
);

export const purchaseOrderCustomerPo = pgTable(
  "purchase_order_customer_po",
  {
    id: text("id").primaryKey(),
    purchaseOrderId: text("purchase_order_id")
      .notNull()
      .references(() => purchaseOrder.id, { onDelete: "cascade" }),
    customerPoId: text("customer_po_id")
      .notNull()
      .references(() => customerPurchaseOrder.id, { onDelete: "cascade" }),
    customerPoNo: text("customer_po_no").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("po_customer_po_po_idx").on(t.purchaseOrderId),
    index("po_customer_po_cpo_idx").on(t.customerPoId),
  ],
);

export const purchaseOrderCustomerPoRelations = relations(purchaseOrderCustomerPo, ({ one }) => ({
  purchaseOrder: one(purchaseOrder, { fields: [purchaseOrderCustomerPo.purchaseOrderId], references: [purchaseOrder.id] }),
  customerPo: one(customerPurchaseOrder, { fields: [purchaseOrderCustomerPo.customerPoId], references: [customerPurchaseOrder.id] }),
}));

/* ============================================================================================================================================================================================================================================
   CUSTOMER PURCHASE ORDER TABLE  (PO issued by customer to us)
=============================================================================================================================================================================================================================================== */

export const customerPurchaseOrder = pgTable(
  "customer_purchase_order",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),

    customerPoNo: text("customer_po_no").notNull(), // The PO number on customer's document

    customerId: text("customer_id").references(() => customer.id),
    customerSnapshot: json("customer_snapshot").$type<{
      title?: string;
      name: string;
      organizationName?: string;
      organizationAddress?: string;
      email?: string;
      contactNo?: string;
    }>(),

    // Links to our documents
    quotationId: text("quotation_id").references(() => quotation.id), // primary (first) quotation for backward compat
    quotationNo: text("quotation_no"),
    quotationLinks: json("quotation_links").$type<{ quotationId: string; quotationNo: string }[]>(),
    salesOrderId: text("sales_order_id").references(() => salesOrder.id),
    salesOrderNo: text("sales_order_no"),

    items: json("items").$type<{
      rowNo: number;
      productCode: string;
      description: string;
      qty: string;
      uom: string;
      unitPrice: string;
      discountPct: string;
      totalPrice: string;
      lineType: string;
      setGroupId?: string;
      setGroupLabel?: string;
      setQty?: string;
      quotationNo?: string;
      originalCode?: string;
      customerId?: string;
      customerName?: string;
      customerOrganization?: string;
      customerOrganizationId?: string;
      _excluded?: boolean;
      descAccepted?: boolean;
      descAcceptedBy?: string;
      prevDescription?: string;
      cpoDescription?: string;
      setCpoTitle?: string;
    }[]>(),

    amount: text("amount").notNull().default("0"),
    currency: text("currency").notNull().default("MYR"),
    // Overall discount carried from the quotation(s): a % (pct > 0) or a fixed RM amount (pct 0). Null: none.
    overallDiscountPct: text("overall_discount_pct"),
    overallDiscountAmt: text("overall_discount_amt"),

    // Scanned / PDF copy of customer's PO (R2 private)
    documentKey: text("document_key"),
    salesPersonName: text("sales_person_name"),
    associateSalesPersons: json("associate_sales_persons").$type<{ id: string; name: string }[]>(),
    notes: text("notes"),
    receivedDate: timestamp("received_date"),
    deliveryDate: timestamp("delivery_date"),
    deliveryAddress: text("delivery_address"),
    status: text("status").notNull().default("received"), // draft | received | acknowledged | fulfilled | cancelled

    createdBy: text("created_by").notNull().references(() => user.id),
    // Document categories (document_category ids, this org's own): carried down the chain
    // quotation → customer PO → sales order → PR → supplier PO → DO → invoice (lib/document-category/inherit.ts)
    categoryIds: json("category_ids").$type<string[]>().default([]).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    index("customer_po_org_idx").on(t.organizationId),
    // the number is unique inside the organization; a cancelled CPO and a draft do not hold it (lib/customer-po/unique-no.ts)
    uniqueIndex("customer_po_org_no_uidx").on(t.organizationId, sql`lower(btrim(${t.customerPoNo}))`).where(sql`${t.status} NOT IN ('cancelled', 'draft')`),
  ],
);

export const customerPurchaseOrderRelations = relations(customerPurchaseOrder, ({ one }) => ({
  organization: one(organization, { fields: [customerPurchaseOrder.organizationId], references: [organization.id] }),
  customer: one(customer, { fields: [customerPurchaseOrder.customerId], references: [customer.id] }),
  quotation: one(quotation, { fields: [customerPurchaseOrder.quotationId], references: [quotation.id] }),
  salesOrder: one(salesOrder, { fields: [customerPurchaseOrder.salesOrderId], references: [salesOrder.id] }),
  createdByUser: one(user, { fields: [customerPurchaseOrder.createdBy], references: [user.id] }),
}));

/* ============================================================================================================================================================================================================================================
   DELIVERY ORDER TABLE
=============================================================================================================================================================================================================================================== */

export const deliveryOrder = pgTable(
  "delivery_order",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),

    doNo: text("do_no").notNull(), // e.g. BMS-DO-2025-0001

    salesOrderId: text("sales_order_id").references(() => salesOrder.id),
    salesOrderNo: text("sales_order_no"),

    // Which CPO within the SO this delivery fulfils
    customerPoId: text("customer_po_id").references((): AnyPgColumn => customerPurchaseOrder.id),
    customerPoNo: text("customer_po_no"),

    customerId: text("customer_id").references(() => customer.id),
    customerSnapshot: json("customer_snapshot").$type<{
      title?: string;
      name: string;
      organizationName?: string;
      organizationAddress?: string;
      email?: string;
      contactNo?: string;
    }>(),

    deliveredTo: text("delivered_to"),
    deliveryAddress: text("delivery_address"),
    deliveryDate: timestamp("delivery_date"),
    notes: text("notes"),
    status: text("status").notNull().default("draft"), // draft | delivered | returned

    // Case DO fields (medical/surgical case-based billing)
    isCaseDo: boolean("is_case_do").notNull().default(false),
    salesPersonId: text("sales_person_id").references(() => user.id),
    salesPersonName: text("sales_person_name"),
    applicationSpecialistId: text("application_specialist_id").references(() => user.id),
    applicationSpecialistName: text("application_specialist_name"),
    caseType: text("case_type"),
    caseDate: timestamp("case_date"),
    mrnNo: text("mrn_no"),
    caseDescription: text("case_description"),
    // Case DO selling price (from the doctor's template, changeable per case):
    // "itemized" = delivery_order_item.unit_price per line, "total" = case_price
    // for the whole case; the invoice made from the DO is prefilled with it
    priceMode: text("price_mode"),
    casePrice: text("case_price"),
    // Case DO in two steps: customer items (delivery_order_customer_item, from
    // the doctor's template — the customer copy and the invoice) are set when
    // the DO is made; the actual items (delivery_order_item) are recorded after
    // the case, and only then is stock deducted. "pending" | "recorded";
    // null = a DO made before this (its items were deducted when created)
    actualStatus: text("actual_status"),
    actualRecordedAt: timestamp("actual_recorded_at"),
    actualRecordedBy: text("actual_recorded_by"),
    // Cancelled (voided) Case DO: status "cancelled" — kept on record with
    // who, when and why; its stock was returned by reversing movements
    cancelledAt: timestamp("cancelled_at"),
    cancelledBy: text("cancelled_by"),
    cancelledByName: text("cancelled_by_name"),
    cancelReason: text("cancel_reason"), // what was done, printed on both Case DO copies
    caseTemplateId: text("case_template_id"),  // the doctor's template it started from, if any

    categoryIds: json("category_ids").$type<string[]>().default([]).notNull(),

    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("delivery_order_no_org_uidx").on(t.organizationId, t.doNo),
    index("delivery_order_org_idx").on(t.organizationId),
  ],
);

export const deliveryOrderItem = pgTable(
  "delivery_order_item",
  {
    id: text("id").primaryKey(),
    deliveryOrderId: text("delivery_order_id")
      .notNull()
      .references(() => deliveryOrder.id, { onDelete: "cascade" }),
    soItemId: text("so_item_id").references(() => salesOrderItem.id, { onDelete: "set null" }),
    rowNo: integer("row_no").notNull(),
    productId: text("product_id").references(() => product.id),
    productCode: text("product_code"),
    description: text("description"),
    qty: text("qty").notNull().default("1"),
    uom: text("uom"),
    setGroupId: text("set_group_id"),
    setGroupLabel: text("set_group_label"),
    setQty: text("set_qty"),
    unitId: text("unit_id"), // which specific asset_unit this line represents (serial-tracked products only)
    // Case DO machines (loan-out lines): back with the specialist the same
    // day, or left at the hospital until returned from the DO page — and the
    // per-case usage fee charged to the hospital, if any (prefills the invoice)
    loanReturnMode: text("loan_return_mode"), // "same_day" | "stays" | "sold" (kept by the hospital)
    usageFee: text("usage_fee"),
    loanPurpose: text("loan_purpose"), // why the asset went out this time: RENTAL | LOAN | DEMO
    salePrice: text("sale_price"), // a lent machine the hospital decided to buy
    unitPrice: text("unit_price"), // Case DO itemized selling price per unit
    // Customer copy (Case DO PDF) — how this line is printed for the hospital;
    // stock is always deducted for the actual item above, and the internal copy
    // shows both. custShow: null = as is | "product" (another catalogue
    // product, with its MDA) | "text" (renamed: hospital's own code / name) |
    // "hide" | "kit" (lines with the same kit name print as one line)
    custShow: text("cust_show"),
    custProductId: text("cust_product_id"),
    custCode: text("cust_code"),
    custDescription: text("cust_description"),
    custQty: text("cust_qty"),
    custUom: text("cust_uom"),
    custReason: text("cust_reason"),
    // Which customer PO / customer this line is for — copied from its source
    // line (lib/trace/item-customer.ts), so it survives an SO combining CPOs.
    sourceCustomerPoId: text("source_customer_po_id"),
    sourceCustomerPoNo: text("source_customer_po_no"),
    customerId: text("customer_id"),
    customerOrganizationId: text("customer_organization_id"),
    customerName: text("customer_name"),
    customerOrganization: text("customer_organization"),
    // Normal DO: quantity the customer sent back so far (partial returns) — see delivery_order_return
    returnedQty: text("returned_qty"),
    // Case DO: where this line's stock was taken from when not the specialist's
    // own field stock (a warehouse or another specialist) — Stock Rules
    takenFromLabel: text("taken_from_label"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("delivery_order_item_do_idx").on(t.deliveryOrderId),
    index("delivery_order_item_product_idx").on(t.productId),
  ],
);

export const deliveryOrderCounter = pgTable("delivery_order_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const deliveryOrderRelations = relations(deliveryOrder, ({ one, many }) => ({
  organization: one(organization, { fields: [deliveryOrder.organizationId], references: [organization.id] }),
  salesOrder: one(salesOrder, { fields: [deliveryOrder.salesOrderId], references: [salesOrder.id] }),
  customer: one(customer, { fields: [deliveryOrder.customerId], references: [customer.id] }),
  createdByUser: one(user, { fields: [deliveryOrder.createdBy], references: [user.id] }),
  items: many(deliveryOrderItem),
}));

export const deliveryOrderItemRelations = relations(deliveryOrderItem, ({ one }) => ({
  deliveryOrder: one(deliveryOrder, { fields: [deliveryOrderItem.deliveryOrderId], references: [deliveryOrder.id] }),
}));

/* ============================================================================================================================================================================================================================================
   INVOICE TABLE
=============================================================================================================================================================================================================================================== */

export const invoice = pgTable(
  "invoice",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),

    invoiceNo: text("invoice_no").notNull(), // e.g. BMS-INV-2025-0001
    invoiceDate: timestamp("invoice_date").defaultNow().notNull(),

    // Customer
    customerId: text("customer_id").references(() => customer.id),
    customerSnapshot: json("customer_snapshot").$type<{
      title?: string;
      name: string;
      organizationName?: string;
      organizationAddress?: string;
      email?: string;
      contactNo?: string;
    }>(),

    // Customer's PO (their authorization document)
    customerPoId: text("customer_po_id").references(() => customerPurchaseOrder.id),
    customerPoNo: text("customer_po_no"), // manual entry fallback

    // Our reference documents
    quotationId: text("quotation_id").references(() => quotation.id),
    quotationNo: text("quotation_no"),
    salesOrderId: text("sales_order_id").references(() => salesOrder.id),
    salesOrderNo: text("sales_order_no"),
    deliveryOrderId: text("delivery_order_id").references(() => deliveryOrder.id),
    deliveryOrderNo: text("delivery_order_no"),

    // Supplier / cost tracking
    purchaseOrderId: text("purchase_order_id").references(() => purchaseOrder.id),
    supplierId: text("supplier_id").references(() => supplier.id),
    supplierSnapshot: json("supplier_snapshot").$type<{
      name: string;
      registrationNo?: string;
      contactPerson?: string;
      contactNo?: string;
      email?: string;
    }>(),

    // Sales persons — primary + additional (cross-org support)
    salesPersonId: text("sales_person_id").references(() => user.id),
    salesPersonName: text("sales_person_name"),
    associateSalesPersons: json("associate_sales_persons")
      .$type<{ id?: string | null; name: string }[]>()
      .default([])
      .notNull(),

    // Application specialist (field support / case attendance)
    applicationSpecialistId: text("application_specialist_id").references(() => user.id),
    applicationSpecialistName: text("application_specialist_name"),

    // Billing address
    billingAddress: text("billing_address"),

    // Set groups
    sets: integer("sets").notNull().default(1),

    // Selling side — what we bill the customer
    subtotal: text("subtotal").notNull().default("0"),
    overallDiscountPct: text("overall_discount_pct").default("0"),
    overallDiscountAmt: text("overall_discount_amt").default("0"),
    sst: text("sst").default("0"),
    sstPct: text("sst_pct").default("0"),
    grandTotal: text("grand_total").notNull().default("0"), // invoice value

    // Cost side — what we paid the supplier
    costTotal: text("cost_total").default("0"),
    expensesTotal: text("expenses_total").default("0"),
    profit: text("profit").default("0"), // grandTotal − costTotal − expensesTotal

    // Surgical case details (from field tracking)
    caseDate: timestamp("case_date"),             // date the procedure was performed
    caseType: text("case_type"),                  // e.g. "EVLT", "MILH", "OTACL"
    caseTime: text("case_time"),                  // e.g. "8am-5pm", "Petang & Malam"
    mrnNo: text("mrn_no"),                        // hospital medical record number

    // Payment
    status: text("status").notNull().default("draft"), // draft | sent | paid | overdue | cancelled
    paymentTerms: text("payment_terms"), // "Net 30", "COD", etc.
    dueDate: timestamp("due_date"),
    paidAt: timestamp("paid_at"),
    paidAmount: text("paid_amount"),
    paymentRef: text("payment_ref"),              // cheque / bank transfer reference

    // Statement of Account
    soaVerified: boolean("soa_verified").default(false).notNull(),

    notes: text("notes"),

    categoryIds: json("category_ids").$type<string[]>().default([]).notNull(),

    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("invoice_no_org_uidx").on(t.organizationId, t.invoiceNo),
    index("invoice_org_idx").on(t.organizationId),
    index("invoice_customer_idx").on(t.customerId),
  ],
);

export const invoiceItem = pgTable(
  "invoice_item",
  {
    id: text("id").primaryKey(),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => invoice.id, { onDelete: "cascade" }),

    rowNo: integer("row_no").notNull(),
    productId: text("product_id"),
    productCode: text("product_code"),
    description: text("description"),
    qty: text("qty").notNull().default("1"),
    uom: text("uom"),

    // Selling price (what we charge customer)
    unitPrice: text("unit_price").default("0"),
    discountPct: text("discount_pct").default("0"),
    discountAmt: text("discount_amt").default("0"),
    totalPrice: text("total_price").default("0"),

    // Cost price (from supplier / PO)
    costUnitPrice: text("cost_unit_price").default("0"),
    costTotal: text("cost_total").default("0"), // qty × costUnitPrice

    // Inherited from SO/quotation item (sell | rent)
    lineType: text("line_type").default("sell"),
    rentalDuration: text("rental_duration"),
    rentalUnit: text("rental_unit"),

    // Set grouping (inherited from SO/quotation)
    setGroupId: text("set_group_id"),
    setGroupLabel: text("set_group_label"),
    setQty: text("set_qty"),
    // Which customer PO / customer this line is for — copied from its source
    // line (lib/trace/item-customer.ts), so it survives an SO combining CPOs.
    sourceCustomerPoId: text("source_customer_po_id"),
    sourceCustomerPoNo: text("source_customer_po_no"),
    customerId: text("customer_id"),
    customerOrganizationId: text("customer_organization_id"),
    customerName: text("customer_name"),
    customerOrganization: text("customer_organization"),

    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("invoice_item_invoice_idx").on(t.invoiceId)],
);

// Other expenses related to the invoice (transport, handling, customs, etc.)
export const invoiceExpense = pgTable(
  "invoice_expense",
  {
    id: text("id").primaryKey(),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => invoice.id, { onDelete: "cascade" }),

    description: text("description").notNull(),
    category: text("category").default("other"), // transport | handling | customs | other
    amount: text("amount").notNull().default("0"),

    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("invoice_expense_invoice_idx").on(t.invoiceId)],
);

export const invoiceCounter = pgTable("invoice_counter", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const invoiceStats = pgTable("invoice_stats", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  totalCount:       integer("total_count").notNull().default(0),
  draftCount:       integer("draft_count").notNull().default(0),
  sentCount:        integer("sent_count").notNull().default(0),
  paidCount:        integer("paid_count").notNull().default(0),
  overdueCount:     integer("overdue_count").notNull().default(0),
  cancelledCount:   integer("cancelled_count").notNull().default(0),
  totalBilled:      text("total_billed").notNull().default("0"),
  totalCollected:   text("total_collected").notNull().default("0"),
  totalOutstanding: text("total_outstanding").notNull().default("0"),
  soaPendingCount:  integer("soa_pending_count").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
});

export const invoiceRelations = relations(invoice, ({ one, many }) => ({
  organization: one(organization, { fields: [invoice.organizationId], references: [organization.id] }),
  customer: one(customer, { fields: [invoice.customerId], references: [customer.id] }),
  customerPo: one(customerPurchaseOrder, { fields: [invoice.customerPoId], references: [customerPurchaseOrder.id] }),
  salesOrder: one(salesOrder, { fields: [invoice.salesOrderId], references: [salesOrder.id] }),
  deliveryOrder: one(deliveryOrder, { fields: [invoice.deliveryOrderId], references: [deliveryOrder.id] }),
  purchaseOrder: one(purchaseOrder, { fields: [invoice.purchaseOrderId], references: [purchaseOrder.id] }),
  supplier: one(supplier, { fields: [invoice.supplierId], references: [supplier.id] }),
  salesPerson: one(user, { fields: [invoice.salesPersonId], references: [user.id] }),
  createdByUser: one(user, { fields: [invoice.createdBy], references: [user.id] }),
  items: many(invoiceItem),
  expenses: many(invoiceExpense),
  commission: one(caseCommission, { fields: [invoice.id], references: [caseCommission.invoiceId] }),
}));

export const invoiceItemRelations = relations(invoiceItem, ({ one }) => ({
  invoice: one(invoice, { fields: [invoiceItem.invoiceId], references: [invoice.id] }),
}));

export const invoiceExpenseRelations = relations(invoiceExpense, ({ one }) => ({
  invoice: one(invoice, { fields: [invoiceExpense.invoiceId], references: [invoice.id] }),
}));

// ── Case commission ────────────────────────────────────────────────────────────
// Tracks attendance fees and surgeon commissions linked to an invoice.
// Kept separate from the invoice so not every invoice needs a commission record.
export const caseCommission = pgTable(
  "case_commission",
  {
    id: text("id").primaryKey(),
    invoiceId: text("invoice_id")
      .notNull()
      .unique() // one commission record per invoice
      .references(() => invoice.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),

    // Attendance commission — paid to the staff member who attended the case
    claimedBy: text("claimed_by"),               // name of attendee e.g. "Taufik"
    claimedByUserId: text("claimed_by_user_id")  // FK if attendee is a system user
      .references(() => user.id),
    docs: text("docs"),                          // claim document ref e.g. "ACA-0324-Taufik"
    attendAmount: text("attend_amount").default("0"), // attendance fee amount

    // Surgeon commission — paid to the surgeon
    surgeonAmount: text("surgeon_amount").default("0"),
    surgeonPaidAt: timestamp("surgeon_paid_at"),

    // Additional incentive tracking
    incentive: text("incentive").default("0"),
    actualAmount: text("actual_amount").default("0"), // actual amount collected vs invoiced

    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    index("case_commission_invoice_idx").on(t.invoiceId),
    index("case_commission_org_idx").on(t.organizationId),
  ],
);

export const caseCommissionRelations = relations(caseCommission, ({ one }) => ({
  invoice: one(invoice, {
    fields: [caseCommission.invoiceId],
    references: [invoice.id],
  }),
  organization: one(organization, {
    fields: [caseCommission.organizationId],
    references: [organization.id],
  }),
  claimedByUser: one(user, {
    fields: [caseCommission.claimedByUserId],
    references: [user.id],
  }),
}));

// ── Document numbering settings ───────────────────────────────────────────────
// One row per document type per org. Falls back to defaults if missing.
export const documentNumberingSetting = pgTable(
  "document_numbering_setting",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    documentType: text("document_type").notNull(), // qt | so | po | do | inv
    prefix: text("prefix").notNull().default(""),
    docCode: text("doc_code").notNull(), // e.g. "SO", "PO", "DO", "INV", "QT"
    separator: text("separator").notNull().default("-"),
    includeYear: integer("include_year").notNull().default(1), // 1 = yes, 0 = no
    paddingLength: integer("padding_length").notNull().default(4),
    numberFormat: text("number_format").notNull().default("standard"), // "standard" | "compact"
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("doc_numbering_org_doc_uq").on(t.organizationId, t.documentType),
  ],
);

/* =========================
   NOTIFICATION
========================= */

export const notification = pgTable(
  "notification",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // "so:submitted" | "so:approved" | "so:rejected" | "so:recalled"
    title: text("title").notNull(),
    body: text("body"),
    link: text("link"),
    isRead: integer("is_read").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("notification_user_idx").on(t.userId),
    index("notification_org_idx").on(t.organizationId),
    index("notification_unread_idx").on(t.userId, t.isRead),
  ],
);

export const notificationRelations = relations(notification, ({ one }) => ({
  user: one(user, { fields: [notification.userId], references: [user.id] }),
  organization: one(organization, { fields: [notification.organizationId], references: [organization.id] }),
}));

// LEDGER ─────────────────────────────────────────────────────────────────────

export const ledgerAccount = pgTable(
  "ledger_account",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    // ASSET | LIABILITY | EQUITY | REVENUE | EXPENSE
    type: text("type").notNull(),
    // e.g. CASH | BANK | ACCOUNTS_RECEIVABLE | ACCOUNTS_PAYABLE | SHARE_CAPITAL | RETAINED_EARNINGS | SALARY_EXPENSE
    subtype: text("subtype"),
    // DEBIT | CREDIT  (Assets + Expenses = DEBIT normal; Liabilities + Equity + Revenue = CREDIT normal)
    normalBalance: text("normal_balance").notNull(),
    description: text("description"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("ledger_account_org_code_uidx").on(t.organizationId, t.code),
    index("ledger_account_org_idx").on(t.organizationId),
  ],
);

export const ledgerEntry = pgTable(
  "ledger_entry",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    entryNo: text("entry_no").notNull(),
    date: text("date").notNull(),          // ISO "YYYY-MM-DD"
    description: text("description").notNull(),
    // CAPITAL_INVESTMENT | SUPPLIER_PAYMENT | CUSTOMER_PAYMENT |
    // REVENUE_RECOGNITION | PURCHASE | PAYROLL | GENERAL_EXPENSE | JOURNAL_ADJUSTMENT
    transactionType: text("transaction_type").notNull(),
    // Polymorphic reference to source doc
    // INVOICE | PURCHASE_ORDER | PAYROLL_PERIOD | NONE
    referenceType: text("reference_type").notNull().default("NONE"),
    referenceId: text("reference_id"),
    referenceNo: text("reference_no"),     // snapshot e.g. "INV-2025-0001"
    // Stakeholder link: CUSTOMER | SUPPLIER | MEMBER | NONE
    stakeholderType: text("stakeholder_type").notNull().default("NONE"),
    stakeholderId: text("stakeholder_id"),
    stakeholderName: text("stakeholder_name"), // snapshot
    totalAmount: text("total_amount").notNull().default("0"),
    // DRAFT | POSTED | VOID
    status: text("status").notNull().default("DRAFT"),
    voidReason: text("void_reason"),
    postedAt: timestamp("posted_at"),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("ledger_entry_no_org_uidx").on(t.organizationId, t.entryNo),
    index("ledger_entry_org_idx").on(t.organizationId),
    index("ledger_entry_date_idx").on(t.date),
    index("ledger_entry_type_idx").on(t.transactionType),
  ],
);

export const ledgerLine = pgTable(
  "ledger_line",
  {
    id: text("id").primaryKey(),
    entryId: text("entry_id")
      .notNull()
      .references(() => ledgerEntry.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => ledgerAccount.id),
    accountCode: text("account_code").notNull(),   // snapshot
    accountName: text("account_name").notNull(),   // snapshot
    debit: text("debit").notNull().default("0"),     // MYR (functional currency) — books of record
    credit: text("credit").notNull().default("0"),   // MYR (functional currency) — books of record
    currency: text("currency"),                      // foreign currency code, e.g. "USD" — null = MYR-only line
    amountForeign: text("amount_foreign"),            // original foreign-currency amount on this line
    exchangeRate: text("exchange_rate"),              // rate used to convert to MYR debit/credit above
    description: text("description"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("ledger_line_entry_idx").on(t.entryId),
    index("ledger_line_account_idx").on(t.accountId),
  ],
);

export const ledgerDocument = pgTable(
  "ledger_document",
  {
    id: text("id").primaryKey(),
    entryId: text("entry_id")
      .notNull()
      .references(() => ledgerEntry.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    // R2 key pattern: "{orgId}/{entryId}/{nanoid}.{ext}"
    fileKey: text("file_key").notNull(),
    fileSize: integer("file_size").notNull(),
    mimeType: text("mime_type").notNull(),
    uploadedBy: text("uploaded_by").notNull().references(() => user.id),
    uploadedAt: timestamp("uploaded_at").defaultNow().notNull(),
  },
  (t) => [
    index("ledger_document_entry_idx").on(t.entryId),
    index("ledger_document_org_idx").on(t.organizationId),
  ],
);

// Relations
export const ledgerAccountRelations = relations(ledgerAccount, ({ one, many }) => ({
  organization: one(organization, { fields: [ledgerAccount.organizationId], references: [organization.id] }),
  lines: many(ledgerLine),
}));

export const ledgerEntryRelations = relations(ledgerEntry, ({ one, many }) => ({
  organization: one(organization, { fields: [ledgerEntry.organizationId], references: [organization.id] }),
  createdByUser: one(user, { fields: [ledgerEntry.createdBy], references: [user.id] }),
  lines: many(ledgerLine),
  documents: many(ledgerDocument),
}));

export const ledgerLineRelations = relations(ledgerLine, ({ one }) => ({
  entry: one(ledgerEntry, { fields: [ledgerLine.entryId], references: [ledgerEntry.id] }),
  account: one(ledgerAccount, { fields: [ledgerLine.accountId], references: [ledgerAccount.id] }),
}));

export const ledgerDocumentRelations = relations(ledgerDocument, ({ one }) => ({
  entry: one(ledgerEntry, { fields: [ledgerDocument.entryId], references: [ledgerEntry.id] }),
  organization: one(organization, { fields: [ledgerDocument.organizationId], references: [organization.id] }),
  uploadedByUser: one(user, { fields: [ledgerDocument.uploadedBy], references: [user.id] }),
}));

export const ledgerEntryInvoice = pgTable(
  "ledger_entry_invoice",
  {
    id: text("id").primaryKey(),
    entryId: text("entry_id")
      .notNull()
      .references(() => ledgerEntry.id, { onDelete: "cascade" }),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => invoice.id, { onDelete: "cascade" }),
    invoiceNo: text("invoice_no").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("lei_entry_invoice_uidx").on(t.entryId, t.invoiceId),
    index("lei_entry_idx").on(t.entryId),
    index("lei_invoice_idx").on(t.invoiceId),
  ],
);

/* =========================
   LEAVE MANAGEMENT
========================= */

export const leaveType = pgTable(
  "leave_type",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    code: text("code").notNull(),
    isPaid: boolean("is_paid").notNull().default(true),
    isActive: boolean("is_active").notNull().default(true),
    requiresDocument: boolean("requires_document").notNull().default(false),
    allowHalfDay: boolean("allow_half_day").notNull().default(true),
    maxDaysPerApplication: integer("max_days_per_application"),
    carryForwardEnabled: boolean("carry_forward_enabled").notNull().default(false),
    maxCarryForward: integer("max_carry_forward"),
    // How many months into the new year a carry-forward stays usable, e.g.
    // 3 = usable through 31 March, then forfeited — null = never expires
    // (today's behavior). Doesn't touch the stored carryForwardDays value
    // itself (kept as a historical record); only excludes it from the
    // available-balance calc past the cutoff. See isCarryForwardExpired in
    // server/leave.ts.
    carryForwardExpiryMonths: integer("carry_forward_expiry_months"),
    // When set, an application against THIS type that's <= this many days is
    // auto-labeled "Emergency Leave" (leaveApplication.leaveTypeName/Code)
    // instead of this type's own name/code — but still draws from this
    // type's own entitlement pool. Emergency Leave isn't a separate balance;
    // it's a short-application subset of whichever type this is set on
    // (normally Annual Leave). Null disables the behavior for this type.
    emergencyThresholdDays: integer("emergency_threshold_days"),
    // Latest day of the month a member can start and still have that month count in
    // their joining year (prorateForJoinYear). 1 = the month counts only from the 1st.
    joinMonthCutoffDay: integer("join_month_cutoff_day").notNull().default(1),
    // Scale the entitlement by months worked in the joining year. Under the Employment Act
    // only annual leave is pro rata, so this is on for Annual Leave and off for the rest.
    prorateForNewJoiners: boolean("prorate_for_new_joiners").notNull().default(false),
    // Org-wide policy toggles — checked against profile.employmentStatus /
    // member.leaveBlockedOnNotice in applyForLeave(). Defaults preserve
    // today's behavior (no restriction) for any existing/custom leave type;
    // seedDefaultLeaveTypes sets Annual Leave's actual values explicitly.
    allowDuringProbation: boolean("allow_during_probation").notNull().default(true),
    blockedDuringNotice: boolean("blocked_during_notice").notNull().default(false),
    // Types whose entitlement is earned via approved leaveCreditRequest rows
    // (e.g. Replacement Leave) instead of the entitlementRules tenure table
    // below — entitlementRules is conventionally left at a flat 0 for these,
    // and leaveEntitlement.earnedDays (credited on each approval) is what
    // actually funds the balance. See applyForReplacementCredit/
    // approveReplacementCredit in server/leave.ts.
    isCreditBased: boolean("is_credit_based").notNull().default(false),
    entitlementRules: json("entitlement_rules")
      .$type<Array<{ minYears: number; maxYears: number | null; days: number }>>()
      .notNull()
      .default([]),
    // Converts hours worked on a single date (a leaveCreditRequest work
    // line) into a day credit — e.g. <4h -> 0, 4-8h -> 0.5, 8h+ -> 1. Same
    // tiered shape as entitlementRules above, just keyed by hours instead
    // of years of service. Empty = fall back to a flat 1 day per date
    // (getCreditDaysForHours in server/leave.ts), so this is optional to
    // configure, not required for credit-based types to function.
    creditHourRules: json("credit_hour_rules")
      .$type<Array<{ minHours: number; maxHours: number | null; days: number }>>()
      .notNull()
      .default([]),
    // Days after an individual leaveCreditRequest is approved that it stays
    // usable — unlike carryForwardExpiryMonths (one shared calendar cutoff
    // per year), each approval gets its own window from its own approval
    // date, snapshotted onto leaveCreditRequest.expiresOn at approval time.
    // Null = never expires. See getEarnedAvailableByType in server/leave.ts.
    creditExpiryDays: integer("credit_expiry_days"),
    sortOrder: integer("sort_order").notNull().default(0),
    description: text("description"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("leave_type_org_code_uidx").on(t.organizationId, t.code),
    index("leave_type_org_idx").on(t.organizationId),
  ],
);

// HR-defined notice-period length (in days), keyed by employment status
// (probation | permanent) x department role (member | manager) — resigning
// managers commonly owe a longer notice than regular staff. Used to
// auto-calculate a resigning member's last working day from member.noticeDate.
// Absence of a row for a given org+status+role combo means "not yet set by
// HR" (no auto-calculation shown), not "zero days".
export const noticePeriodPolicy = pgTable(
  "notice_period_policy",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    employmentStatus: text("employment_status").notNull(), // "probation" | "permanent"
    departmentRole: text("department_role").notNull(), // "member" | "manager"
    noticePeriodDays: integer("notice_period_days").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("notice_period_policy_org_key_uidx").on(t.organizationId, t.employmentStatus, t.departmentRole),
  ],
);

export const leaveEntitlement = pgTable(
  "leave_entitlement",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    leaveTypeId: text("leave_type_id")
      .notNull()
      .references(() => leaveType.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    entitledDays: text("entitled_days").notNull().default("0"),
    usedDays: text("used_days").notNull().default("0"),
    pendingDays: text("pending_days").notNull().default("0"),
    carryForwardDays: text("carry_forward_days").notNull().default("0"),
    // Credited by approveReplacementCredit as replacement-leave-style
    // requests are approved (server/leave.ts) — additive like
    // carryForwardDays/openingBalance below, so ensureEntitlement's
    // entitledDays resync (which only recomputes from entitlementRules)
    // never touches or wipes it.
    earnedDays: text("earned_days").notNull().default("0"),
    // Manual starting balance carried in from before this system (e.g. migrating a running company)
    openingBalance: text("opening_balance").notNull().default("0"),
    openingBalanceSetBy: text("opening_balance_set_by").references(() => user.id),
    openingBalanceSetAt: timestamp("opening_balance_set_at"),
    // Days already taken before this system was adopted (tracked manually,
    // e.g. mid-year rollout) — subtracted from remaining, unlike
    // openingBalance above which is added. One-off backfill for the year
    // this was recorded in; does not carry forward to future years.
    openingUsedDays: text("opening_used_days").notNull().default("0"),
    openingUsedDaysSetBy: text("opening_used_days_set_by").references(() => user.id),
    openingUsedDaysSetAt: timestamp("opening_used_days_set_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("leave_entitlement_unique").on(t.organizationId, t.userId, t.leaveTypeId, t.year),
    index("leave_entitlement_user_idx").on(t.userId, t.organizationId),
  ],
);

export const leaveApplication = pgTable(
  "leave_application",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationNo: text("application_no").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    leaveTypeId: text("leave_type_id")
      .notNull()
      .references(() => leaveType.id),
    leaveTypeName: text("leave_type_name").notNull(),
    leaveTypeCode: text("leave_type_code").notNull(),
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull(),
    totalDays: text("total_days").notNull(),
    isHalfDay: boolean("is_half_day").notNull().default(false),
    halfDayPeriod: text("half_day_period"),
    reason: text("reason"),
    status: text("status").notNull().default("PENDING"),
    // Set when someone else (an approver / HR) recorded this leave for the
    // member — e.g. an MC the member never applied for in the system. Such
    // leave is approved on recording; null = applied for by the member.
    recordedBy: text("recorded_by"),
    // When the member acknowledged the leave recorded for them (dashboard
    // notice "OK, noted"); null = not yet seen / acknowledged
    recordedAcknowledgedAt: timestamp("recorded_acknowledged_at"),
    reviewedBy: text("reviewed_by").references(() => user.id),
    reviewedAt: timestamp("reviewed_at"),
    reviewComment: text("review_comment"),
    cancelledBy: text("cancelled_by").references(() => user.id),
    cancelledAt: timestamp("cancelled_at"),
    cancelReason: text("cancel_reason"),
    // Cancelling APPROVED leave needs an approver: the leave stays APPROVED (days still counted)
    // while the request is "PENDING"; then "APPROVED" (status becomes CANCELLED) or "REJECTED".
    cancelRequestStatus: text("cancel_request_status"),
    cancelRequestedAt: timestamp("cancel_requested_at"),
    cancelReviewedBy: text("cancel_reviewed_by").references(() => user.id),
    cancelReviewedAt: timestamp("cancel_reviewed_at"),
    cancelReviewComment: text("cancel_review_comment"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("leave_application_no_org_uidx").on(t.organizationId, t.applicationNo),
    index("leave_application_user_idx").on(t.userId, t.organizationId),
    index("leave_application_status_idx").on(t.status, t.organizationId),
    index("leave_application_date_idx").on(t.startDate),
  ],
);

// The "earn" side of a credit-based leave type (e.g. Replacement Leave) —
// distinct from leaveApplication (the "spend" side). Approving one of these
// credits leaveEntitlement.earnedDays; it never touches usedDays/pendingDays
// itself. See applyForReplacementCredit/approveReplacementCredit in
// server/leave.ts.
export const leaveCreditRequest = pgTable(
  "leave_credit_request",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    requestNo: text("request_no").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    leaveTypeId: text("leave_type_id")
      .notNull()
      .references(() => leaveType.id),
    leaveTypeName: text("leave_type_name").notNull(),
    leaveTypeCode: text("leave_type_code").notNull(),
    // Inclusive range of off-days/public holidays worked, in exchange for
    // the credit — every calendar date in this range (weekends included,
    // deliberately) gets its own itemized entry in workLines below.
    dateFrom: text("date_from").notNull(),
    dateUntil: text("date_until").notNull(),
    totalDays: text("total_days").notNull(),
    // One compulsory entry per date in [dateFrom, dateUntil] — the specific
    // hours worked and reason for that day, so an approver reviews each day
    // individually rather than trusting a single lump total. `days` is
    // computed server-side from timeFrom/timeUntil against the leave type's
    // creditHourRules at submission time and snapshotted here (same
    // rationale as leaveApplication snapshotting leaveTypeName/Code) so it
    // stays accurate even if the rules are edited later.
    workLines: json("work_lines")
      .$type<Array<{ date: string; timeFrom: string; timeUntil: string; reason: string; days: number }>>()
      .notNull()
      .default([]),
    status: text("status").notNull().default("PENDING"),
    reviewedBy: text("reviewed_by").references(() => user.id),
    reviewedAt: timestamp("reviewed_at"),
    reviewComment: text("review_comment"),
    // Set only on approval, from leaveType.creditExpiryDays at that moment
    // (a snapshot — editing the type's setting afterward doesn't change
    // already-approved requests). Null = never expires. Compared as a plain
    // "YYYY-MM-DD" string against today in getEarnedAvailableByType.
    expiresOn: text("expires_on"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("leave_credit_request_no_org_uidx").on(t.organizationId, t.requestNo),
    index("leave_credit_request_user_idx").on(t.userId, t.organizationId),
    index("leave_credit_request_status_idx").on(t.status, t.organizationId),
  ],
);

export const leaveDocument = pgTable(
  "leave_document",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => leaveApplication.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    fileKey: text("file_key").notNull(),
    fileSize: integer("file_size").notNull(),
    mimeType: text("mime_type").notNull(),
    uploadedBy: text("uploaded_by").notNull().references(() => user.id),
    uploadedAt: timestamp("uploaded_at").defaultNow().notNull(),
  },
  (t) => [
    index("leave_document_application_idx").on(t.applicationId),
    index("leave_document_org_idx").on(t.organizationId),
  ],
);

export const leaveTypeRelations = relations(leaveType, ({ one, many }) => ({
  organization: one(organization, { fields: [leaveType.organizationId], references: [organization.id] }),
  entitlements: many(leaveEntitlement),
  applications: many(leaveApplication),
}));

export const leaveEntitlementRelations = relations(leaveEntitlement, ({ one }) => ({
  organization: one(organization, { fields: [leaveEntitlement.organizationId], references: [organization.id] }),
  user: one(user, { fields: [leaveEntitlement.userId], references: [user.id] }),
  leaveType: one(leaveType, { fields: [leaveEntitlement.leaveTypeId], references: [leaveType.id] }),
}));

export const leaveApplicationRelations = relations(leaveApplication, ({ one, many }) => ({
  organization: one(organization, { fields: [leaveApplication.organizationId], references: [organization.id] }),
  user: one(user, { fields: [leaveApplication.userId], references: [user.id] }),
  leaveType: one(leaveType, { fields: [leaveApplication.leaveTypeId], references: [leaveType.id] }),
  reviewedByUser: one(user, { fields: [leaveApplication.reviewedBy], references: [user.id] }),
  cancelledByUser: one(user, { fields: [leaveApplication.cancelledBy], references: [user.id] }),
  documents: many(leaveDocument),
}));

export const leaveCreditRequestRelations = relations(leaveCreditRequest, ({ one }) => ({
  organization: one(organization, { fields: [leaveCreditRequest.organizationId], references: [organization.id] }),
  user: one(user, { fields: [leaveCreditRequest.userId], references: [user.id] }),
  leaveType: one(leaveType, { fields: [leaveCreditRequest.leaveTypeId], references: [leaveType.id] }),
  reviewedByUser: one(user, { fields: [leaveCreditRequest.reviewedBy], references: [user.id] }),
}));

export const leaveDocumentRelations = relations(leaveDocument, ({ one }) => ({
  application: one(leaveApplication, { fields: [leaveDocument.applicationId], references: [leaveApplication.id] }),
  organization: one(organization, { fields: [leaveDocument.organizationId], references: [organization.id] }),
  uploadedByUser: one(user, { fields: [leaveDocument.uploadedBy], references: [user.id] }),
}));


/* =========================
   CLAIM MANAGEMENT
========================= */

export const claimType = pgTable(
  "claim_type",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    code: text("code").notNull(),
    // LOCAL | OVERSEAS | ENTERTAINMENT_FORM
    category: text("category").notNull().default("LOCAL"),
    // AMOUNT | KM — determines claim entry mode for travel section
    unitType: text("unit_type").notNull().default("AMOUNT"),
    // Rate per km for LOCAL travel. Null for non-km types.
    ratePerUnit: text("rate_per_unit"),
    requiresReceipt: boolean("requires_receipt").notNull().default(true),
    maxAmountPerClaim: text("max_amount_per_claim"),
    maxAmountPerYear: text("max_amount_per_year"),
    hotelCapPerNight: text("hotel_cap_per_night"),
    mealBreakfastRate: text("meal_breakfast_rate"),
    mealLunchRate: text("meal_lunch_rate"),
    mealDinnerRate: text("meal_dinner_rate"),
    isActive: boolean("is_active").notNull().default(true),
    description: text("description"),
    sortOrder: integer("sort_order").notNull().default(0),
    // Ledger: expense account to debit when this claim type is approved
    debitAccountId: text("debit_account_id").references(() => ledgerAccount.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("claim_type_org_code_uidx").on(t.organizationId, t.code),
    index("claim_type_org_idx").on(t.organizationId),
  ],
);

export const claimApplication = pgTable(
  "claim_application",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationNo: text("application_no").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    claimTypeId: text("claim_type_id")
      .notNull()
      .references(() => claimType.id),
    claimTypeName: text("claim_type_name").notNull(),
    claimTypeCode: text("claim_type_code").notNull(),
    claimDate: text("claim_date").notNull(),           // ISO YYYY-MM-DD (monthly: YYYY-MM-01)
    description: text("description").notNull(),
    unitType: text("unit_type").notNull().default("AMOUNT"),
    quantity: text("quantity"),
    ratePerUnit: text("rate_per_unit"),
    amount: text("amount").notNull().default("0"),     // total in MYR
    status: text("status").notNull().default("PENDING"), // DRAFT | PENDING | CHECKED | APPROVED | REJECTION_REVIEW | REJECTED | CANCELLED
    // REJECTION_REVIEW = approver rejected, awaiting the checker's confirm-or-
    // overturn decision (see rejectClaim/confirmClaimRejection/
    // sendClaimRejectionBackToApprover in server/claim.ts) — not yet a final
    // REJECTED, so the submitter isn't told until the checker confirms.
    // Checker (first-level review)
    checkedBy: text("checked_by").references(() => user.id),
    checkedAt: timestamp("checked_at"),
    checkerComment: text("checker_comment"),
    // Approver (final review)
    reviewedBy: text("reviewed_by").references(() => user.id),
    reviewedAt: timestamp("reviewed_at"),
    reviewComment: text("review_comment"),
    cancelledBy: text("cancelled_by").references(() => user.id),
    cancelledAt: timestamp("cancelled_at"),
    cancelReason: text("cancel_reason"),
    // Auto-posted journal entry created on approval
    journalEntryId: text("journal_entry_id").references(() => ledgerEntry.id, { onDelete: "set null" }),
    // Bank transfer tracking — set once finance has actually paid an approved claim.
    // Independent of `status` (stays APPROVED); absence of paidAt means unpaid.
    paidAt: timestamp("paid_at"),
    paidBy: text("paid_by").references(() => user.id),
    // Owner recall of an approval (the latest one): the claim went back for re-approval
    recalledBy: text("recalled_by").references(() => user.id),
    recalledAt: timestamp("recalled_at"),
    recallReason: text("recall_reason"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("claim_application_no_org_uidx").on(t.organizationId, t.applicationNo),
    index("claim_application_user_idx").on(t.userId, t.organizationId),
    index("claim_application_status_idx").on(t.status, t.organizationId),
  ],
);

export const claimDocument = pgTable(
  "claim_document",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => claimApplication.id, { onDelete: "cascade" }),
    lineItemId: text("line_item_id")
      .references(() => claimLineItem.id, { onDelete: "set null" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    fileKey: text("file_key").notNull(),
    fileSize: integer("file_size").notNull(),
    mimeType: text("mime_type").notNull(),
    uploadedBy: text("uploaded_by").notNull().references(() => user.id),
    uploadedAt: timestamp("uploaded_at").defaultNow().notNull(),
  },
  (t) => [
    index("claim_document_application_idx").on(t.applicationId),
    index("claim_document_org_idx").on(t.organizationId),
  ],
);

export const claimLineItem = pgTable(
  "claim_line_item",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => claimApplication.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull(),
    // LOCAL:   TRAVEL | TOLL | PARKING | MOBILE | IN_BASE_ENT | OTHER_LOCAL
    // OVERSEAS: OVERSEAS_MYR | OVERSEAS_FX | OVERSEAS_OTHER
    category: text("category").notNull(),
    lineDate: text("line_date").notNull(),
    description: text("description"),
    fromLocation: text("from_location"),
    toLocation: text("to_location"),
    distanceKm: text("distance_km"),
    ratePerUnit: text("rate_per_unit"),
    venue: text("venue"),
    destination: text("destination"),
    currency: text("currency"),
    amountForeign: text("amount_foreign"),
    exchangeRate: text("exchange_rate"),
    amountMyr: text("amount_myr").notNull(),
    sortOrder: integer("sort_order").default(0).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // Checker correction (edit) — frozen snapshot set only on first edit
    originalAmountMyr: text("original_amount_myr"),
    originalDescription: text("original_description"),
    editedBy: text("edited_by").references(() => user.id),
    editedAt: timestamp("edited_at"),
    editReason: text("edit_reason"),
    // Checker slash (reject this line) — toggle
    slashed: boolean("slashed").notNull().default(false),
    slashedBy: text("slashed_by").references(() => user.id),
    slashedAt: timestamp("slashed_at"),
    slashReason: text("slash_reason"),
    // Set only on TRAVEL-category rows created from an approved travel form
    travelFormId: text("travel_form_id").references(() => travelForm.id, { onDelete: "set null" }),
  },
  (t) => [
    index("claim_line_item_app_idx").on(t.applicationId),
    index("claim_line_item_org_idx").on(t.organizationId),
  ],
);

export const claimEntertainmentDetail = pgTable("claim_entertainment_detail", {
  id: text("id").primaryKey(),
  applicationId: text("application_id")
    .notNull()
    .references(() => claimApplication.id, { onDelete: "cascade" }),
  organizationId: text("organization_id").notNull(),
  eventDate: text("event_date").notNull(),
  restaurantName: text("restaurant_name").notNull(),
  customerName: text("customer_name").notNull(),
  departmentOrganization: text("department_organization").notNull(),
  purpose: text("purpose").notNull(),
  amount: text("amount").notNull(),
  sortOrder: integer("sort_order").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  // Checker correction (edit) — frozen snapshot set only on first edit
  originalAmount: text("original_amount"),
  originalPurpose: text("original_purpose"),
  editedBy: text("edited_by").references(() => user.id),
  editedAt: timestamp("edited_at"),
  editReason: text("edit_reason"),
  // Checker slash (reject this line) — toggle
  slashed: boolean("slashed").notNull().default(false),
  slashedBy: text("slashed_by").references(() => user.id),
  slashedAt: timestamp("slashed_at"),
  slashReason: text("slash_reason"),
},
(t) => [
  index("claim_ent_detail_app_idx").on(t.applicationId),
]);

// Maps a line-item category (or "ENTERTAINMENT_FORM") → ledger expense account for the org.
// Used by approveClaim to post per-category debit lines instead of a single catch-all.
export const claimCategoryAccount = pgTable(
  "claim_category_account",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // LINE_CATEGORY value (TRAVEL | TOLL | PARKING | …) OR "ENTERTAINMENT_FORM"
    category: text("category").notNull(),
    ledgerAccountId: text("ledger_account_id")
      .notNull()
      .references(() => ledgerAccount.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("claim_category_account_org_cat_uidx").on(t.organizationId, t.category),
    index("claim_category_account_org_idx").on(t.organizationId),
  ],
);

export const claimCategoryAccountRelations = relations(claimCategoryAccount, ({ one }) => ({
  organization: one(organization, { fields: [claimCategoryAccount.organizationId], references: [organization.id] }),
  ledgerAccount: one(ledgerAccount, { fields: [claimCategoryAccount.ledgerAccountId], references: [ledgerAccount.id] }),
}));

export const claimTypeRelations = relations(claimType, ({ one, many }) => ({
  organization: one(organization, { fields: [claimType.organizationId], references: [organization.id] }),
  applications: many(claimApplication),
  debitAccount: one(ledgerAccount, { fields: [claimType.debitAccountId], references: [ledgerAccount.id] }),
}));

export const claimApplicationRelations = relations(claimApplication, ({ one, many }) => ({
  organization: one(organization, { fields: [claimApplication.organizationId], references: [organization.id] }),
  user: one(user, { fields: [claimApplication.userId], references: [user.id] }),
  claimType: one(claimType, { fields: [claimApplication.claimTypeId], references: [claimType.id] }),
  reviewedByUser: one(user, { fields: [claimApplication.reviewedBy], references: [user.id], relationName: "claim_reviewedBy" }),
  cancelledByUser: one(user, { fields: [claimApplication.cancelledBy], references: [user.id], relationName: "claim_cancelledBy" }),
  journalEntry: one(ledgerEntry, { fields: [claimApplication.journalEntryId], references: [ledgerEntry.id] }),
  documents: many(claimDocument),
  lineItems: many(claimLineItem),
  entertainmentDetails: many(claimEntertainmentDetail),
}));

export const claimDocumentRelations = relations(claimDocument, ({ one }) => ({
  application: one(claimApplication, { fields: [claimDocument.applicationId], references: [claimApplication.id] }),
  organization: one(organization, { fields: [claimDocument.organizationId], references: [organization.id] }),
  uploadedByUser: one(user, { fields: [claimDocument.uploadedBy], references: [user.id] }),
}));

export const claimLineItemRelations = relations(claimLineItem, ({ one }) => ({
  application: one(claimApplication, { fields: [claimLineItem.applicationId], references: [claimApplication.id] }),
  travelForm: one(travelForm, { fields: [claimLineItem.travelFormId], references: [travelForm.id] }),
}));

export const claimEntertainmentDetailRelations = relations(claimEntertainmentDetail, ({ one }) => ({
  application: one(claimApplication, { fields: [claimEntertainmentDetail.applicationId], references: [claimApplication.id] }),
}));


/* =========================
   TRAVEL FORM (pre-trip authorization)
========================= */

export const travelForm = pgTable(
  "travel_form",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationNo: text("application_no").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // Derived server-side from travel_form_stop rows at write time: earliest/
    // latest stop date and the sum of each stop's estimated cost. Purpose is
    // per-journey, stored on each travel_form_stop row instead of here.
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull(),
    estimatedCost: text("estimated_cost"),
    notes: text("notes"),
    status: text("status").notNull().default("PENDING"), // PENDING | APPROVED | REJECTED | CANCELLED
    reviewedBy: text("reviewed_by").references(() => user.id),
    reviewedAt: timestamp("reviewed_at"),
    reviewComment: text("review_comment"),
    cancelledBy: text("cancelled_by").references(() => user.id),
    cancelledAt: timestamp("cancelled_at"),
    cancelReason: text("cancel_reason"),
    // Cancelling an APPROVED trip needs an approver: it stays APPROVED while the request is
    // "PENDING"; then "APPROVED" (status becomes CANCELLED) or "REJECTED".
    cancelRequestStatus: text("cancel_request_status"),
    cancelRequestedAt: timestamp("cancel_requested_at"),
    cancelReviewedBy: text("cancel_reviewed_by").references(() => user.id),
    cancelReviewedAt: timestamp("cancel_reviewed_at"),
    cancelReviewComment: text("cancel_review_comment"),
    // Set once linked into a submitted claim line item — hides it from the picker
    claimedAt: timestamp("claimed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    uniqueIndex("travel_form_no_org_uidx").on(t.organizationId, t.applicationNo),
    index("travel_form_user_idx").on(t.userId, t.organizationId),
    index("travel_form_status_idx").on(t.status, t.organizationId),
  ],
);

export const travelFormDocument = pgTable(
  "travel_form_document",
  {
    id: text("id").primaryKey(),
    travelFormId: text("travel_form_id")
      .notNull()
      .references(() => travelForm.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    fileKey: text("file_key").notNull(),
    fileSize: integer("file_size").notNull(),
    mimeType: text("mime_type").notNull(),
    uploadedBy: text("uploaded_by").notNull().references(() => user.id),
    uploadedAt: timestamp("uploaded_at").defaultNow().notNull(),
  },
  (t) => [
    index("travel_form_document_form_idx").on(t.travelFormId),
    index("travel_form_document_org_idx").on(t.organizationId),
  ],
);

export const travelFormStop = pgTable(
  "travel_form_stop",
  {
    id: text("id").primaryKey(),
    travelFormId: text("travel_form_id")
      .notNull()
      .references(() => travelForm.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    sortOrder: integer("sort_order").notNull().default(0),
    stopDate: text("stop_date").notNull(),
    fromLocation: text("from_location").notNull(),
    toLocation: text("to_location").notNull(),
    // Explicit "this leg starts a new journey" marker (set via "Add Separate
    // Journey"). Journey grouping normally infers breaks from route
    // continuity alone, but that's fooled when two genuinely separate trips
    // happen to share a location (e.g. both start from the same home base)
    // — this flag overrides that inference and is the source of truth once
    // persisted, rather than only living in client state during editing.
    journeyBreak: boolean("journey_break").notNull().default(false),
    mode: text("mode").notNull().default("OWN_VEHICLE"), // TRAVEL_MODE value, required, per-leg
    // Shared across every leg of the same journey (a "separate journey"
    // added on the form gets its own purpose; legs chained onto one journey
    // via Add Stop / Add Return Leg carry the same purpose forward).
    purpose: text("purpose").notNull(),
    distanceKm: text("distance_km"),
    estimatedCost: text("estimated_cost"), // per-leg, auto-filled then editable
  },
  (t) => [
    index("travel_form_stop_form_idx").on(t.travelFormId),
    index("travel_form_stop_org_idx").on(t.organizationId),
  ],
);

export const travelFormRelations = relations(travelForm, ({ one, many }) => ({
  organization: one(organization, { fields: [travelForm.organizationId], references: [organization.id] }),
  user: one(user, { fields: [travelForm.userId], references: [user.id] }),
  reviewedByUser: one(user, { fields: [travelForm.reviewedBy], references: [user.id], relationName: "travel_form_reviewedBy" }),
  cancelledByUser: one(user, { fields: [travelForm.cancelledBy], references: [user.id], relationName: "travel_form_cancelledBy" }),
  documents: many(travelFormDocument),
  stops: many(travelFormStop),
  claimLineItems: many(claimLineItem),
}));

export const travelFormDocumentRelations = relations(travelFormDocument, ({ one }) => ({
  travelForm: one(travelForm, { fields: [travelFormDocument.travelFormId], references: [travelForm.id] }),
  organization: one(organization, { fields: [travelFormDocument.organizationId], references: [organization.id] }),
  uploadedByUser: one(user, { fields: [travelFormDocument.uploadedBy], references: [user.id] }),
}));

export const travelFormStopRelations = relations(travelFormStop, ({ one }) => ({
  travelForm: one(travelForm, { fields: [travelFormStop.travelFormId], references: [travelForm.id] }),
  organization: one(organization, { fields: [travelFormStop.organizationId], references: [organization.id] }),
}));


/* =========================
   DOCUMENT CATEGORY
========================= */

export const documentCategory = pgTable(
  "document_category",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").default("#6366f1"),
    isDefault: boolean("is_default").default(false).notNull(),
    position: integer("position").default(0).notNull(),
    // Optional intercompany billing rule for this category — when set,
    // maybeCreateIntercompanyPoForCaseInvoice (server/purchase-order.ts)
    // auto-raises a value-only PO to intercompanyOrgId for
    // intercompanySharePercent% of a Case DO invoice's total whenever that
    // invoice is tagged with this category, regardless of which org's stock
    // ledger the case's own consumption resolved to (see
    // resolveFieldStockOrg in server/delivery-order.ts — a separate,
    // physical-inventory-accuracy concern). Both fields are only ever set
    // together; either null means no rule. intercompanyOrgId must be one of
    // this org's owner-group siblings (server-verified, see
    // resolveIntercompanyOrgId in server/document-category.ts).
    intercompanyOrgId: text("intercompany_org_id").references(() => organization.id, { onDelete: "set null" }),
    intercompanySharePercent: text("intercompany_share_percent"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("document_category_org_idx").on(t.organizationId),
  ],
);

export const documentCategoryRelations = relations(documentCategory, ({ one }) => ({
  organization: one(organization, { fields: [documentCategory.organizationId], references: [organization.id] }),
}));

/* =========================
   CATEGORY ALLOWANCE (sales person / application specialist)
========================= */

/* =========================
   CUSTOM COMMISSION
   HR-defined commission types (e.g. "Case commission"). A type has roles —
   each mapped to a person on the invoice — and a rate per category × day type.
   Earnings are generated per invoice into invoice_allowance.
========================= */
export const commissionType = pgTable(
  "commission_type",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("commission_type_org_name_uidx").on(t.organizationId, t.name),
    index("commission_type_org_idx").on(t.organizationId),
  ],
);

// A role within a commission type, e.g. "Sales Person" taking the invoice's sales
// person(s). `source` says which person on the invoice earns it.
export const commissionRole = pgTable(
  "commission_role",
  {
    id: text("id").primaryKey(),
    typeId: text("type_id")
      .notNull()
      .references(() => commissionType.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    source: text("source").notNull(), // sales_person | application_specialist
    // When several people fill the source (sales person + associates):
    // full_each | split | primary_only
    multiMode: text("multi_mode").notNull().default("full_each"),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [
    uniqueIndex("commission_role_type_name_uidx").on(t.typeId, t.name),
    index("commission_role_type_idx").on(t.typeId),
  ],
);

// Default rate for (role, category, day type). No row = that role earns nothing there.
export const commissionRate = pgTable(
  "commission_rate",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    roleId: text("role_id")
      .notNull()
      .references(() => commissionRole.id, { onDelete: "cascade" }),
    categoryId: text("category_id")
      .notNull()
      .references(() => documentCategory.id, { onDelete: "cascade" }),
    dayType: text("day_type").notNull(), // weekday | weekend | holiday
    rate: numeric("rate", { precision: 12, scale: 2 }).notNull(),
  },
  (t) => [
    uniqueIndex("commission_rate_role_cat_day_uidx").on(t.roleId, t.categoryId, t.dayType),
    index("commission_rate_org_idx").on(t.organizationId),
  ],
);

// Per-person override of commission_rate: replaces the default for that
// (role, category, day type). Only ever narrows which rate applies — it never
// disables a commission the default would pay.
export const memberCommissionRate = pgTable(
  "member_commission_rate",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    roleId: text("role_id")
      .notNull()
      .references(() => commissionRole.id, { onDelete: "cascade" }),
    categoryId: text("category_id")
      .notNull()
      .references(() => documentCategory.id, { onDelete: "cascade" }),
    dayType: text("day_type").notNull(),
    rate: numeric("rate", { precision: 12, scale: 2 }).notNull(),
  },
  (t) => [
    uniqueIndex("member_commission_rate_uidx").on(t.userId, t.roleId, t.categoryId, t.dayType),
    index("member_commission_rate_org_idx").on(t.organizationId),
  ],
);

// Org-defined public holiday calendar — a case falling on one of these
// dates earns the (optional, higher) holiday allowance rate instead of the
// weekday/weekend rate. Takes precedence even if the date also falls on a
// weekend.
export const publicHoliday = pgTable(
  "public_holiday",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    date: text("date").notNull(), // YYYY-MM-DD
    name: text("name").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("public_holiday_org_date_uidx").on(t.organizationId, t.date),
    index("public_holiday_org_idx").on(t.organizationId),
  ],
);

// Company calendar. One row per company: whether its calendar is shared with the other companies
// under the same owner. No row = shared. Two companies see each other only if both share.
export const calendarSetting = pgTable("calendar_setting", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  shareWithGroup: boolean("share_with_group").notNull().default(true),
  updatedBy: text("updated_by").references(() => user.id),
  updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
});

// Anything on the company calendar that isn't leave, travel or a public holiday (those come from
// their own tables): meetings, training, exhibitions, outstation visits, work from home, other.
// userId null = the whole company; otherwise it is one member's entry.
// Most items one catalogue PDF may contain, per company. No row = the default (lib/catalogue-limit.ts).
export const catalogueSetting = pgTable("catalogue_setting", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  maxItems: integer("max_items").notNull(),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const calendarEvent = pgTable(
  "calendar_event",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("other"), // meeting | training | exhibition | outstation | wfh | other
    title: text("title").notNull(),
    startDate: text("start_date").notNull(), // YYYY-MM-DD
    endDate: text("end_date").notNull(),
    startTime: text("start_time"), // HH:MM, null = all day
    endTime: text("end_time"),
    location: text("location"),
    notes: text("notes"),
    createdBy: text("created_by").references(() => user.id),
    // private = only its owner sees it; pending = owner asked to share it, waiting for an approver;
    // public = everyone who can see the calendar; rejected = the approver said no (owner still sees it)
    visibility: text("visibility").notNull().default("public"),
    reviewNote: text("review_note"),
    reviewedBy: text("reviewed_by").references(() => user.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [
    index("calendar_event_org_date_idx").on(t.organizationId, t.startDate),
    index("calendar_event_user_idx").on(t.userId),
  ],
);

export const publicHolidayRelations = relations(publicHoliday, ({ one }) => ({
  organization: one(organization, { fields: [publicHoliday.organizationId], references: [organization.id] }),
}));

// One row per (invoice, role, category) that actually earned an allowance —
// itemized rather than collapsed, so the statement can show a breakdown
// when an invoice carries more than one rated category. Generated/refreshed
// automatically whenever the source invoice is created or edited (see
// recomputeInvoiceAllowances in server/invoice-allowance.ts); once a row is
// marked "paid" it's treated as locked and left untouched by later recomputes.
export const invoiceAllowance = pgTable(
  "invoice_allowance",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => invoice.id, { onDelete: "cascade" }),
    invoiceNo: text("invoice_no").notNull(),

    userId: text("user_id").notNull().references(() => user.id),
    userName: text("user_name").notNull(),
    role: text("role").notNull(), // snapshot of the commission role name

    commissionTypeId: text("commission_type_id").references(() => commissionType.id, { onDelete: "set null" }),
    commissionRoleId: text("commission_role_id").references(() => commissionRole.id, { onDelete: "set null" }),

    categoryId: text("category_id").references(() => documentCategory.id, { onDelete: "set null" }),
    categoryName: text("category_name").notNull(),

    dayType: text("day_type").notNull(), // weekday | weekend
    rate: text("rate").notNull(),
    amount: text("amount").notNull(),
    caseDate: timestamp("case_date"),

    status: text("status").default("pending").notNull(), // pending | paid
    paidAt: timestamp("paid_at"),
    paidBy: text("paid_by").references(() => user.id),
    // Payslip this allowance is included in; marked paid when its period is published
    payslipId: text("payslip_id").references(() => payslip.id, { onDelete: "set null" }),

    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    index("invoice_allowance_payslip_idx").on(t.payslipId),
    uniqueIndex("invoice_allowance_invoice_user_role_cat_uidx").on(t.invoiceId, t.userId, t.commissionRoleId, t.categoryId, t.dayType),
    index("invoice_allowance_org_idx").on(t.organizationId),
    index("invoice_allowance_invoice_idx").on(t.invoiceId),
    index("invoice_allowance_user_idx").on(t.userId),
  ],
);

export const invoiceAllowanceRelations = relations(invoiceAllowance, ({ one }) => ({
  organization: one(organization, { fields: [invoiceAllowance.organizationId], references: [organization.id] }),
  invoice: one(invoice, { fields: [invoiceAllowance.invoiceId], references: [invoice.id] }),
  user: one(user, { fields: [invoiceAllowance.userId], references: [user.id] }),
  category: one(documentCategory, { fields: [invoiceAllowance.categoryId], references: [documentCategory.id] }),
  commissionType: one(commissionType, { fields: [invoiceAllowance.commissionTypeId], references: [commissionType.id] }),
  paidByUser: one(user, { fields: [invoiceAllowance.paidBy], references: [user.id], relationName: "invoiceAllowancePaidBy" }),
}));

/* =========================
   SALES ACTIVITY
========================= */

export const salesActivity = pgTable(
  "sales_activity",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    date: text("date").notNull(), // YYYY-MM-DD
    customerOrganization: text("customer_organization").notNull(),
    customerName: text("customer_name").notNull(),
    productCategory: text("product_category").notNull(),
    remark: text("remark"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("sales_activity_org_idx").on(t.organizationId),
    index("sales_activity_user_idx").on(t.userId),
    index("sales_activity_date_idx").on(t.date),
  ],
);

export const salesActivityRelations = relations(salesActivity, ({ one }) => ({
  organization: one(organization, { fields: [salesActivity.organizationId], references: [organization.id] }),
  user: one(user, { fields: [salesActivity.userId], references: [user.id] }),
}));

/* =========================
   WARRANT 2026
========================= */
export const warrant2026Config = pgTable("warrant_2026_config", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  columns: json("columns").notNull().default([]), // kept for potential future use
  sheetUrl: text("sheet_url"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const warrant2026ConfigRelations = relations(warrant2026Config, ({ one }) => ({
  organization: one(organization, { fields: [warrant2026Config.organizationId], references: [organization.id] }),
}));

export const warrant2026Row = pgTable(
  "warrant_2026_row",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    rowIndex: integer("row_index").notNull().default(0),
    cells: json("cells").notNull().default([]), // string[] — one value per column index
    updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedByName: text("updated_by_name"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("warrant_2026_org_idx").on(t.organizationId),
    index("warrant_2026_row_order_idx").on(t.organizationId, t.rowIndex),
  ],
);

export const warrant2026RowRelations = relations(warrant2026Row, ({ one }) => ({
  organization: one(organization, { fields: [warrant2026Row.organizationId], references: [organization.id] }),
  editor: one(user, { fields: [warrant2026Row.updatedBy], references: [user.id] }),
}));

/* =========================
   SCHEMA EXPORT
========================= */

export const schema = {
  user,
  session,
  account,
  verification,
  organization,
  member,
  invitation,
  organizationRole,
  team,
  teamMember,
  profile,
  product,
  userRelations,
  sessionRelations,
  accountRelations,
  organizationRelations,
  organizationRoleRelations,
  memberRelations,
  invitationRelations,
  // Custom Schema
  userPermission,
  userPermissionRelations,
  approvalSetting,
  orgDefaultPermission,
  sensitivePermission,
  permission,
  permissionRelations,
  teamRelations,
  teamMemberRelations,
  profileRelations,
  productRelations,
  // human resources
  payrollPeriod,
  payslip,
  payrollPeriodRelations,
  payslipRelations,
  organizationProfile,
  organizationProfileRelations,
  customer,
  customerRelations,
  customerOrganization,
  customerOrganizationRelations,
  customerCompany,
  customerCompanyRelations,
  quotation,
  quotationItem,
  quotationCounter,
  quotationRelations,
  quotationItemRelations,
  // supplier
  supplier,
  supplierRelations,
  // sales order
  salesOrder,
  salesOrderItem,
  salesOrderCounter,
  salesOrderRelations,
  salesOrderItemRelations,
  // purchase order
  purchaseOrder,
  purchaseOrderItem,
  purchaseOrderCounter,
  intercompanyPurchaseOrderCounter,
  purchaseRequisitionCounter,
  purchaseRequisition,
  purchaseRequisitionItem,
  purchaseOrderCustomerPo,
  purchaseOrderRelations,
  purchaseOrderItemRelations,
  purchaseOrderCustomerPoRelations,
  // goods receipt
  goodsReceipt,
  goodsReceiptItem,
  goodsReceiptCounter,
  goodsReceiptRelations,
  goodsReceiptItemRelations,
  // packing list
  packingList,
  packingListItem,
  packingListCounter,
  packingListRelations,
  packingListItemRelations,
  // customer purchase order
  customerPurchaseOrder,
  customerPurchaseOrderRelations,
  // delivery order
  deliveryOrder,
  deliveryOrderItem,
  deliveryOrderCounter,
  deliveryOrderRelations,
  deliveryOrderItemRelations,
  // invoice
  invoice,
  invoiceItem,
  invoiceExpense,
  invoiceCounter,
  invoiceStats,
  invoiceRelations,
  invoiceItemRelations,
  invoiceExpenseRelations,
  // case commission
  caseCommission,
  caseCommissionRelations,
  // document numbering
  documentNumberingSetting,
  // department
  department,
  // member department assignments (junction)
  memberDepartment,
  // owner-approval queue for invites / department assignments made by non-owners
  pendingInvitation,
  pendingDepartmentAssignment,
  // notifications
  notification,
  notificationRelations,
  // ledger
  ledgerAccount,
  ledgerEntry,
  ledgerLine,
  ledgerDocument,
  ledgerEntryInvoice,
  ledgerAccountRelations,
  ledgerEntryRelations,
  ledgerLineRelations,
  ledgerDocumentRelations,
  // leave management
  leaveType,
  leaveEntitlement,
  leaveApplication,
  leaveCreditRequest,
  leaveDocument,
  leaveTypeRelations,
  leaveEntitlementRelations,
  leaveApplicationRelations,
  leaveCreditRequestRelations,
  leaveDocumentRelations,
  // claim management
  claimType,
  claimApplication,
  claimDocument,
  claimLineItem,
  claimEntertainmentDetail,
  claimCategoryAccount,
  claimTypeRelations,
  claimApplicationRelations,
  claimDocumentRelations,
  claimLineItemRelations,
  claimEntertainmentDetailRelations,
  claimCategoryAccountRelations,
  // travel form
  travelForm,
  travelFormDocument,
  travelFormStop,
  travelFormRelations,
  travelFormDocumentRelations,
  travelFormStopRelations,
  // inventory
  stockLevel,
  stockMovement,
  stockLevelRelations,
  stockMovementRelations,
  stockRequest,
  staffStockLimit,
  stockRequestRelations,
  staffStockLimitRelations,
  // consignment
  consignmentCounter,
  consignment,
  consignmentItem,
  consignmentUsage,
  consignmentRelations,
  consignmentItemRelations,
  consignmentUsageRelations,
  // document categories
  documentCategory,
  documentCategoryRelations,
  // sales activity
  salesActivity,
  salesActivityRelations,
  // warrant 2026
  warrant2026Config,
  warrant2026ConfigRelations,
  warrant2026Row,
  warrant2026RowRelations,
};


// ── Case templates: a doctor's usual cases ───────────────────────────────────
// One doctor (customer) has many templates — e.g. Mr Atiki: "MILH standard",
// "MILH + PLDD" — each with the case category, description and the items
// usually used, so a Case DO for that doctor starts pre-filled.
export const caseTemplate = pgTable(
  "case_template",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => customer.id, { onDelete: "cascade" }),
    // the hospital this template is for (a doctor working at several keeps one
    // per hospital); null = any of the doctor's hospitals
    customerOrgId: text("customer_org_id").references(() => customerOrganization.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    categoryIds: json("category_ids").$type<string[]>().default([]).notNull(),
    description: text("description"),
    isDefault: boolean("is_default").notNull().default(false), // filled in automatically when the doctor is picked
    // Selling price: "itemized" (a price per item) or "total" (one price for the whole case)
    priceMode: text("price_mode").notNull().default("itemized"),
    totalPrice: text("total_price"),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (t) => [index("case_template_customer_idx").on(t.customerId), index("case_template_org_idx").on(t.organizationId)],
);

export const caseTemplateItem = pgTable(
  "case_template_item",
  {
    id: text("id").primaryKey(),
    templateId: text("template_id").notNull().references(() => caseTemplate.id, { onDelete: "cascade" }),
    rowNo: integer("row_no").notNull(),
    productId: text("product_id").references(() => product.id, { onDelete: "set null" }),
    productCode: text("product_code"),
    description: text("description"),
    qty: text("qty").notNull().default("1"),
    uom: text("uom"),
    unitPrice: text("unit_price"), // selling price per unit (itemized pricing)
    // Machines: which kind of unit to pick from the specialist's holding
    // (SALE | ASSET, null = any) and, for a company asset, how it goes out
    machineUse: text("machine_use"),
    loanPurpose: text("loan_purpose"), // RENTAL | LOAN | DEMO
    loanReturnMode: text("loan_return_mode"), // same_day | stays
    usageFee: text("usage_fee"), // charged to the hospital per case; null = no charge
    // Customer copy (Case DO PDF) — how this line is printed for the hospital;
    // stock is always deducted for the actual item above, and the internal copy
    // shows both. custShow: null = as is | "product" (another catalogue
    // product, with its MDA) | "text" (renamed: hospital's own code / name) |
    // "hide" | "kit" (lines with the same kit name print as one line)
    custShow: text("cust_show"),
    custProductId: text("cust_product_id"),
    custCode: text("cust_code"),
    custDescription: text("cust_description"),
    custQty: text("cust_qty"),
    custUom: text("cust_uom"),
    custReason: text("cust_reason"),
  },
  (t) => [index("case_template_item_template_idx").on(t.templateId)],
);


// ── Case DO customer items ───────────────────────────────────────────────────
// What a Case DO shows the hospital (customer copy) and bills (invoice): from
// the doctor's template, editable until invoiced. A catalogue product (its MDA
// number and certificate print) or a free-text line (e.g. a package name).
// The stock actually used is recorded separately (delivery_order_item).
export const deliveryOrderCustomerItem = pgTable(
  "delivery_order_customer_item",
  {
    id: text("id").primaryKey(),
    deliveryOrderId: text("delivery_order_id").notNull().references(() => deliveryOrder.id, { onDelete: "cascade" }),
    rowNo: integer("row_no").notNull(),
    productId: text("product_id").references(() => product.id, { onDelete: "set null" }),
    productCode: text("product_code"),
    description: text("description"),
    qty: text("qty").notNull().default("1"),
    uom: text("uom"),
    unitPrice: text("unit_price"), // itemized selling price per unit
  },
  (t) => [index("do_customer_item_do_idx").on(t.deliveryOrderId)],
);

// ── Stock rules ──────────────────────────────────────────────────────────────
// Per company: how strictly a Case DO must be covered by stock someone holds.
// record_flag (pilot): usage beyond what's held is saved and listed as a
// shortfall · warn: same, with a reason from the person recording · enforce:
// blocked (an override permission can still record it, with a reason).
export const stockRuleSetting = pgTable("stock_rule_setting", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id").notNull().unique().references(() => organization.id, { onDelete: "cascade" }),
  mode: text("mode").notNull().default("record_flag"), // record_flag | warn | enforce
  enforceFrom: timestamp("enforce_from"),               // enforce scheduled: warn until this date
  checkOnCreate: boolean("check_on_create").notNull().default(false),
  checkOnRecord: boolean("check_on_record").notNull().default(true),
  allowTakenFrom: boolean("allow_taken_from").notNull().default(true),
  allowNegative: boolean("allow_negative").notNull().default(false),
  exemptGroupIds: json("exempt_group_ids").$type<string[]>().notNull().default([]),
  exemptProductIds: json("exempt_product_ids").$type<string[]>().notNull().default([]),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const stockRuleLog = pgTable("stock_rule_log", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  changedBy: text("changed_by"),
  changedByName: text("changed_by_name"),
  summary: text("summary").notNull(), // what changed, readable
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [index("stock_rule_log_org_idx").on(t.organizationId)]);

// Usage recorded beyond what the location held — to reconcile (transfer the
// stock that was really there, correct the count, or explain it)
export const stockShortfall = pgTable("stock_shortfall", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  deliveryOrderId: text("delivery_order_id").references(() => deliveryOrder.id, { onDelete: "cascade" }),
  doNo: text("do_no"),
  locationLabel: text("location_label").notNull(), // Field:<user> or a warehouse
  productId: text("product_id").notNull(),
  productCode: text("product_code"),
  usedQty: text("used_qty").notNull(),
  heldQty: text("held_qty").notNull(),
  shortQty: text("short_qty").notNull(),
  mode: text("mode").notNull(),        // the rule in force when recorded
  reason: text("reason"),              // warn: why it was recorded anyway / override reason
  override: boolean("override").notNull().default(false),
  recordedBy: text("recorded_by"),
  status: text("status").notNull().default("open"), // open | resolved
  resolution: text("resolution"),      // transfer | adjustment | explained
  resolutionNote: text("resolution_note"),
  resolvedBy: text("resolved_by"),
  resolvedAt: timestamp("resolved_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [index("stock_shortfall_org_idx").on(t.organizationId, t.status), index("stock_shortfall_do_idx").on(t.deliveryOrderId)]);

// ── DO returns ───────────────────────────────────────────────────────────────
// Goods a customer sent back after a (normal) DO was delivered — all or part
// of it, possibly several times. Each return puts its quantities back into the
// warehouse they left (RETURN movements) and is kept with who, when and why.
export const deliveryOrderReturn = pgTable(
  "delivery_order_return",
  {
    id: text("id").primaryKey(),
    deliveryOrderId: text("delivery_order_id").notNull().references(() => deliveryOrder.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    items: json("items").$type<{ itemId: string; productCode: string | null; description: string | null; qty: number; uom: string | null }[]>().notNull(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdByName: text("created_by_name"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("do_return_do_idx").on(t.deliveryOrderId)],
);

// ── Item groups ──────────────────────────────────────────────────────────────
// User-defined groups of products ("Laser fibres", "Haemostatic", "Machines")
// so long stock lists read in sections. Shared across the owner's companies
// (like the product catalogue). A product can be in several groups
// (item_group_product) and is then listed under each. Ordered by sort_order.
export const itemGroup = pgTable(
  "item_group",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("item_group_org_idx").on(t.organizationId)],
);

export const itemGroupProduct = pgTable(
  "item_group_product",
  {
    groupId: text("group_id").notNull().references(() => itemGroup.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull().references(() => product.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.productId] }), index("item_group_product_product_idx").on(t.productId)],
);

// ── Live refresh ─────────────────────────────────────────────────────────────
// One counter per company and area, bumped by database triggers whenever that
// area's tables change (see scripts/live-triggers.sql). Open pages poll these
// (cheap) and re-fetch only when a counter moved — app/api/live/route.ts.
export const changeCounter = pgTable(
  "change_counter",
  {
    organizationId: text("organization_id").notNull(),
    scope: text("scope").notNull(),
    version: bigint("version", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.scope] })],
);

// Sticker label layouts for packing-list labels — an organisation can keep
// several named layouts, shared by everyone who prints labels for it. Exactly
// one is the default (opened first on the labels page).
export const labelTemplate = pgTable(
  "label_template",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull().default("Default"),
    isDefault: boolean("is_default").notNull().default(false),
    design: json("design").notNull(),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    index("label_template_org_idx").on(t.organizationId),
    uniqueIndex("label_template_org_name_uidx").on(t.organizationId, t.name),
  ],
);


// Brand → Best Medical code conversions. A hospital orders by another brand's
// catalogue code (medicon, geister, bolton surgical, …); each row records the
// Best Medical code to emboss for it. Built from past order sheets (seeded by
// scripts/seed-brand-conversion.ts, topped up from the Brand Conversion page).
// A brand code can have several rows when it was converted differently over
// time — useCount says how often, so the most-used one is the default.
export const brandConversion = pgTable(
  "brand_conversion",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    brandName: text("brand_name").notNull().default(""), // normalised, e.g. "medicon"; "" when unknown
    brandCode: text("brand_code").notNull(), // as written, e.g. "01.27.03"
    codeKey: text("code_key").notNull(), // upper-cased, spaces removed — what lookups match on
    bestMedicalCode: text("best_medical_code").notNull(),
    description: text("description"), // last description seen with this conversion
    uom: text("uom"),
    useCount: integer("use_count").notNull().default(1),
    lastSeen: text("last_seen"), // YYYY-MM-DD of the newest order sheet it appeared in
    source: text("source"), // where it came from: file name, "manual", "import"
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("brand_conversion_uidx").on(t.organizationId, t.brandName, t.codeKey, t.bestMedicalCode),
    index("brand_conversion_key_idx").on(t.organizationId, t.codeKey),
  ],
);

// Each replacement shipment a supplier sends against a pending return is one
// "attempt". A return is only closed once the GOOD units across all its
// attempts cover the returned qty — a replacement that is itself defective or
// short leaves the return open and adds another attempt, instead of the old
// "link = resolved" shortcut that lost the trail. Links to a packing-list LINE
// (not the whole packing list) with an allocated qty, so a shipment mixing
// replacement units with fresh PO stock (even for the same product) stays
// separable. qtyGood/qtyFailed stay null until that packing list is inspected.
// A correction to a packing-list line after its inspection was completed —
// maker-checker: requested first, applied only when approved. See
// requestPackingListAmendment / decidePackingListAmendment.
// Migration: drizzle/0058_packing_list_amendment.sql
export const packingListAmendment = pgTable(
  "packing_list_amendment",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    packingListId: text("packing_list_id")
      .notNull()
      .references(() => packingList.id, { onDelete: "cascade" }),
    packingListItemId: text("packing_list_item_id")
      .notNull()
      .references(() => packingListItem.id, { onDelete: "cascade" }),
    goodsReceiptItemId: text("goods_receipt_item_id").references(() => goodsReceiptItem.id, { onDelete: "set null" }),
    grNo: text("gr_no"),
    kind: text("kind").notNull().default("amend"), // amend | remove
    status: text("status").notNull().default("pending"), // pending | approved | rejected | cancelled
    oldQtyReceived: text("old_qty_received").notNull(),
    oldQtyReturn: text("old_qty_return").notNull(),
    oldQtyRepair: text("old_qty_repair").notNull(),
    newQtyReceived: text("new_qty_received").notNull(),
    newQtyReturn: text("new_qty_return").notNull(),
    newQtyRepair: text("new_qty_repair").notNull(),
    newReturnNotes: text("new_return_notes"),
    newRepairNotes: text("new_repair_notes"),
    stockDelta: text("stock_delta").notNull(),
    reason: text("reason").notNull(),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => user.id),
    requestedAt: timestamp("requested_at").defaultNow().notNull(),
    decidedBy: text("decided_by").references(() => user.id),
    decidedAt: timestamp("decided_at"),
    decisionNotes: text("decision_notes"),
  },
  (t) => [
    index("pla_plitem_idx").on(t.packingListItemId),
    index("pla_pl_idx").on(t.packingListId),
    index("pla_org_status_idx").on(t.organizationId, t.status),
  ],
);

export type PackingListRevisionLine = {
  poNo: string | null;
  lineNo: number | null;
  code: string | null;
  description: string | null;
  qty: number;
  uom: string | null;
  // Added from the "Complete items" tab: the PO line had nothing left to pack,
  // so this quantity is on top of what was ordered
  complete?: boolean;
};

// Lines taken off / PO lines added to a packing list whose inspection is
// still open — maker-checker, applied only when approved. See
// requestPackingListRevision / decidePackingListRevision.
// Migration: drizzle/0059_packing_list_revision.sql
export const packingListRevision = pgTable(
  "packing_list_revision",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    packingListId: text("packing_list_id")
      .notNull()
      .references(() => packingList.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"), // pending | approved | rejected | cancelled
    addItems: json("add_items").$type<{ purchaseOrderItemId: string; qty: number; complete?: boolean }[]>().notNull(),
    removeItemIds: json("remove_item_ids").$type<string[]>().notNull(),
    summary: json("summary").$type<{ add: PackingListRevisionLine[]; remove: PackingListRevisionLine[] }>().notNull(),
    reason: text("reason").notNull(),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => user.id),
    requestedAt: timestamp("requested_at").defaultNow().notNull(),
    decidedBy: text("decided_by").references(() => user.id),
    decidedAt: timestamp("decided_at"),
    decisionNotes: text("decision_notes"),
  },
  (t) => [
    index("plr_pl_idx").on(t.packingListId),
    index("plr_org_status_idx").on(t.organizationId, t.status),
  ],
);

export const returnReplacementAttempt = pgTable(
  "return_replacement_attempt",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    goodsReceiptItemId: text("goods_receipt_item_id")
      .notNull()
      .references(() => goodsReceiptItem.id, { onDelete: "cascade" }),
    packingListItemId: text("packing_list_item_id")
      .notNull()
      .references(() => packingListItem.id, { onDelete: "cascade" }),
    attemptNo: integer("attempt_no").notNull(),
    qtyAllocated: text("qty_allocated").notNull(),
    qtyGood: text("qty_good"),
    qtyFailed: text("qty_failed"),
    status: text("status").notNull().default("linked"), // linked | inspected
    createdBy: text("created_by").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    inspectedAt: timestamp("inspected_at"),
  },
  (t) => [
    index("rra_return_idx").on(t.goodsReceiptItemId),
    uniqueIndex("rra_return_plitem_uidx").on(t.goodsReceiptItemId, t.packingListItemId),
    index("rra_plitem_idx").on(t.packingListItemId),
  ],
);

// ── Company documents: PDFs a company uploads itself (price lists, profiles, ...), attachable to quotations ──
export const organizationDocument = pgTable(
  "organization_document",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    fileKey: text("file_key").notNull(),
    fileName: text("file_name").notNull(),
    fileSize: integer("file_size").notNull().default(0),
    createdBy: text("created_by").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("organization_document_org_idx").on(t.organizationId)],
);
