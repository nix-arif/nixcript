import {
  LayoutDashboardIcon,
  FileTextIcon,
  ShoppingCartIcon,
  TruckIcon,
  ReceiptIcon,
  ComponentIcon,
  ShieldIcon,
  WrenchIcon,
  UserIcon,
  PackageOpen,
  WarehouseIcon,
  HardHat,
  FolderOpenIcon,
  BuildingIcon,
  BuildingIcon as ProcurementIcon,
  BookOpenIcon,
  LayersIcon,
  ArrowLeftRightIcon,
  LifeBuoyIcon,
  HandshakeIcon,
} from "lucide-react";
import React from "react";

export type NavSubItem = {
  // "{org}" is replaced by the active organization's name
  title: string;
  url: string;
  permission?: string;
  // Shown greyed out and not clickable, with `hint` as its tooltip
  disabled?: boolean;
  hint?: string;
  // Optional heading shown above the first item of a run with this section
  section?: string;
};

export type NavGroup = {
  title: string;
  url: string;
  icon: React.ReactNode;
  isActive?: boolean;
  items: NavSubItem[];
};

export const navConfig: NavGroup[] = [
  {
    title: "Overview",
    url: "/dashboard",
    icon: React.createElement(LayoutDashboardIcon),
    items: [
      { title: "Home",     url: "/dashboard"           },
      { title: "Company Calendar", url: "/dashboard/organization/org-calendar" },
      { title: "Calendar Approvals", url: "/dashboard/organization/org-calendar/approvals", permission: "calendar:approve" },
      { title: "Workflow", url: "/dashboard/workflow", permission: "sales-order:read" },
    ],
  },
  {
    title: "Centralize",
    url: "#",
    icon: React.createElement(LayersIcon),
    items: [
      { title: "Customer POs", url: "/dashboard/sales/customer-po/centralized", permission: "customer-po:read:centralized" },
      { title: "Intercompany POs", url: "/dashboard/sales/customer-po/centralized/intercompany", permission: "customer-po:read:centralized" },
      { title: "Sales Orders", url: "/dashboard/sales/order/centralized", permission: "sales-order:read:centralized" },
      { title: "Supplier POs", url: "/dashboard/procurement/purchase-order/centralized", permission: "purchase-order:read:centralized" },
      { title: "Packing Lists", url: "/dashboard/procurement/packing-list/centralized", permission: "packing-list:read:centralized" },
      { title: "Packing List Summary", url: "/dashboard/procurement/packing-list/centralized/summary", permission: "packing-list:read:centralized" },
      { title: "Goods Receipts", url: "/dashboard/procurement/goods-receipt/centralized", permission: "goods-receipt:read:centralized" },
      { title: "Returns & Surplus", url: "/dashboard/procurement/receiving-issues/centralized", permission: "goods-receipt:read:centralized" },
      { title: "Pending from Supplier", url: "/dashboard/procurement/pending-from-supplier/centralized", permission: "purchase-order:read:centralized" },
      { title: "Item Tracking", url: "/dashboard/procurement/item-tracking/centralized", permission: "purchase-order:read:centralized" },
    ],
  },
  {
    title: "Sales",
    url: "#",
    icon: React.createElement(ShoppingCartIcon),
    items: [
      { title: "Customers",    url: "/dashboard/sales/customer",      permission: "customer:read"    },
      { title: "Quotations",   url: "/dashboard/sales/quotation",     permission: "quotation:read"   },
      { title: "Customer POs", url: "/dashboard/sales/customer-po",   permission: "customer-po:read" },
      { title: "Sales Orders", url: "/dashboard/sales/order",         permission: "sales-order:read" },
      { title: "Customer Issues", url: "/dashboard/sales/customer-issues", permission: "customer-issue:read" },
      { title: "Activity Log", url: "/dashboard/sales/activity",      permission: "customer:read"    },
    ],
  },
  {
    title: "Procurement",
    url: "#",
    icon: React.createElement(ProcurementIcon),
    items: [
      { title: "Suppliers",            url: "/dashboard/procurement/supplier",        permission: "supplier:read"       },
      { title: "Purchase Requisition", url: "/dashboard/procurement/requisition",   permission: "purchase-requisition:read" },
      { title: "Supplier POs",         url: "/dashboard/procurement/purchase-order", permission: "purchase-order:read" },
      { title: "Packing Lists",        url: "/dashboard/procurement/packing-list",   permission: "purchase-order:read" },
      { title: "Packing List Summary", url: "/dashboard/procurement/packing-list/summary", permission: "purchase-order:read" },
      { title: "Goods Receipts",       url: "/dashboard/procurement/goods-receipt",  permission: "purchase-order:read" },
      { title: "Returns & Surplus",    url: "/dashboard/procurement/receiving-issues", permission: "purchase-order:read" },
      { title: "Pending from Supplier", url: "/dashboard/procurement/pending-from-supplier", permission: "purchase-order:read" },
      { title: "Supplier Claims",      url: "/dashboard/procurement/supplier-claims", permission: "supplier-claim:read" },
    ],
  },
  {
    title: "Fulfillment",
    url: "#",
    icon: React.createElement(TruckIcon),
    items: [
      { title: "Delivery Orders",     url: "/dashboard/fulfillment/delivery", permission: "delivery-order:read" },
      { title: "Case Templates",      url: "/dashboard/fulfillment/delivery/case-templates", permission: "delivery-order:read" },
      { title: "Invoices",            url: "/dashboard/fulfillment/invoice",  permission: "invoice:read"         },
      { title: "Statement of Account", url: "/dashboard/fulfillment/soa",     permission: "invoice:read"         },
    ],
  },
  {
    title: "Ledger",
    url: "#",
    icon: React.createElement(BookOpenIcon),
    items: [
      { title: "Accounts Receivable", url: "/dashboard/ledger/accounts-receivable", permission: "accounts-receivable:read" },
      { title: "Journal Entries",   url: "/dashboard/ledger/entries",       permission: "account:read" },
      { title: "Chart of Accounts", url: "/dashboard/ledger/accounts",      permission: "account:read" },
      { title: "Trial Balance",     url: "/dashboard/ledger/trial-balance",  permission: "account:read" },
      { title: "Subsidiary Ledger", url: "/dashboard/ledger/subsidiary-ledger", permission: "account:read" },
    ],
  },
  {
    title: "Product",
    url: "#",
    icon: React.createElement(PackageOpen),
    items: [
      { title: "Product Search",          url: "/dashboard/products/search",                    permission: "product:read" },
      { title: "Product Glossary",        url: "/dashboard/products/glossary",                  permission: "product:read" },
      { title: "Catalogue",               url: "/dashboard/products/catalogue",                 permission: "product:read" },
      { title: "MDA Certificate Generator", url: "/dashboard/products/mda-certificate-generator", permission: "product:read" },
      { title: "Items Price Check",       url: "/dashboard/products/items-price",               permission: "product:read" },
      { title: "Update Selling Price",    url: "/dashboard/products/update-price",              permission: "product:update-price" },
      { title: "Upload Product Images",   url: "/dashboard/products/upload-images",             permission: "product:upload-image" },
      { title: "Picture Reference",       url: "/dashboard/products/picture-ref",               permission: "product:read" },
      { title: "Brand Conversion",        url: "/dashboard/products/brand-conversion",          permission: "brand-conversion:read" },
    ],
  },
  {
    title: "Inventory",
    url: "#",
    icon: React.createElement(WarehouseIcon),
    items: [
      { title: "Stock Overview",    url: "/dashboard/inventory",                      permission: "inventory:read"    },
      { title: "Field Stock",       url: "/dashboard/inventory/field-stock",          permission: "inventory:read"    },
      { title: "Transfer to Rep",   url: "/dashboard/inventory/field-stock/transfer", permission: "inventory:create"  },
      { title: "Pending Approvals", url: "/dashboard/inventory/approvals",            permission: "inventory:approve" },
      { title: "Movement History",  url: "/dashboard/inventory/movements",            permission: "inventory:read"    },
      { title: "Lots & Serial Numbers", url: "/dashboard/inventory/serialized-units", permission: "inventory:read"    },
      { title: "Item Groups",       url: "/dashboard/inventory/item-groups",          permission: "inventory:read"    },
      { title: "Stock Rules",       url: "/dashboard/inventory/stock-rules",          permission: "inventory:read"    },
    ],
  },
  {
    // One module for agent (sibling company) and customer consignment
    title: "Consignment",
    url: "#",
    icon: React.createElement(ArrowLeftRightIcon),
    items: [
      { title: "Consignments", url: "/dashboard/consignment",          permission: "consignment:read"   },
      { title: "New",          url: "/dashboard/consignment/new",      permission: "consignment:manage" },
      { title: "External agents", url: "/dashboard/consignment/partners", permission: "consignment:read" },
      { title: "Balance",      url: "/dashboard/consignment/balance",  permission: "consignment:read"   },
      { title: "Settlement",   url: "/dashboard/consignment/settlement", permission: "consignment:settle" },
      { title: "Settings",     url: "/dashboard/consignment/settings", permission: "consignment:read"   },
    ],
  },
  {
    title: "Organization",
    url: "#",
    icon: React.createElement(ComponentIcon),
    items: [
      { title: "Members",              url: "/dashboard/organization/members",              permission: "member:read"               },
      { title: "Departments",          url: "/dashboard/organization/departments",          permission: "department:read"           },
      { title: "Roles",                url: "/dashboard/organization/roles",                permission: "organization-role:update"  },
      { title: "Organization Profile", url: "/dashboard/organization/organization-profile", permission: "organization-profile:read" },
      { title: "Document Settings",    url: "/dashboard/organization/document-settings",    permission: "document-settings:update" },
      { title: "Categories",           url: "/dashboard/organization/categories",           permission: "organization-profile:read" },
      { title: "Admin Invoices",       url: "/dashboard/organization/invoices",             permission: "organization-profile:update" },
      { title: "Payslip Settings",     url: "/dashboard/human-resources/payslip-settings",  permission: "payslip:create", section: "Human Resources" },
      { title: "Custom Commission",    url: "/dashboard/organization/custom-commission",    permission: "allowance:manage", section: "Human Resources" },
    ],
  },
  {
    title: "Projects",
    url: "#",
    icon: React.createElement(FolderOpenIcon),
    items: [
      { title: "Government",   url: "/dashboard/project/government",   permission: "quotation:create" },
      { title: "Warrant 2026", url: "/dashboard/project/warrant-2026"                                 },
    ],
  },
  {
    title: "Human Resources",
    url: "#",
    icon: React.createElement(HardHat),
    items: [
      { title: "Payroll",        url: "/dashboard/human-resources/payroll",              permission: "payslip:read:all", section: "Payroll" },
      { title: "My Payslips",    url: "/dashboard/human-resources/payslips",             permission: "payslip:read:own", section: "Payroll" },
      { title: "My Leave",       url: "/dashboard/human-resources/leave",                permission: "leave:read:own", section: "Leave" },
      { title: "Leave Approvals",url: "/dashboard/human-resources/leave/approvals",      permission: "leave:approve", section: "Leave" },
      { title: "Record Leave",   url: "/dashboard/human-resources/leave/approvals/record", permission: "leave:record", section: "Leave" },
      { title: "Leave Types",    url: "/dashboard/human-resources/leave/types",          permission: "leave:manage", section: "Leave" },
      { title: "Leave Balances", url: "/dashboard/human-resources/leave/balances",       permission: "leave:manage", section: "Leave" },
      { title: "Leave Policy", url: "/dashboard/human-resources/leave/policy", permission: "leave:manage", section: "Leave" },
      { title: "Leave Report",   url: "/dashboard/human-resources/leave/report",         permission: "leave:read:all", section: "Leave" },
      { title: "Leave Summary",  url: "/dashboard/human-resources/leave/summary",        permission: "leave:summary", section: "Leave" },
      { title: "My Claims",      url: "/dashboard/human-resources/claim",               permission: "claim:read:own", section: "Claims" },
      { title: "Claim Checker",  url: "/dashboard/human-resources/claim/checker",        permission: "claim:check", section: "Claims" },
      { title: "Claim Approvals",url: "/dashboard/human-resources/claim/approvals",      permission: "claim:approve", section: "Claims" },
      { title: "Claim Types",    url: "/dashboard/human-resources/claim/types",          permission: "claim:manage", section: "Claims" },
      { title: "All Claims",     url: "/dashboard/human-resources/claim/all",            permission: "claim:read:all", section: "Claims" },
      // no permission: every staff member can see their own performance reviews (access follows being named on the review)
      { title: "My Reviews",     url: "/dashboard/human-resources/performance",          section: "Performance" },
      { title: "Team Reviews",   url: "/dashboard/human-resources/performance/team",     permission: "review:conduct", section: "Performance" },
      { title: "Review Periods", url: "/dashboard/human-resources/performance/periods",  permission: "review:manage", section: "Performance" },
      { title: "Review Templates", url: "/dashboard/human-resources/performance/templates", permission: "review:manage", section: "Performance" },
      { title: "All Assessments", url: "/dashboard/human-resources/performance/all",      permission: "review:assessments:read", section: "Performance" },
      { title: "My Travel Forms",  url: "/dashboard/human-resources/travel",             permission: "travel:read:own", section: "Travel" },
      { title: "Travel Approvals", url: "/dashboard/human-resources/travel/approvals",   permission: "travel:approve", section: "Travel" },
      { title: "All Travel Forms", url: "/dashboard/human-resources/travel/all",         permission: "travel:read:all", section: "Travel" },
      { title: "My Allowances",       url: "/dashboard/human-resources/allowance",       permission: "allowance:read:own", section: "Allowance" },
      { title: "Allowance Statement", url: "/dashboard/human-resources/allowance/all",   permission: "allowance:read:all", section: "Allowance" },
    ],
  },
  {
    title: "Admin",
    url: "#",
    icon: React.createElement(ShieldIcon),
    items: [
      { title: "Access Control",       url: "/dashboard/admin/permissions",        permission: "permission:read" },
      { title: "Default Permissions",  url: "/dashboard/admin/default-permissions", permission: "permission:read" },
      { title: "Approvals",            url: "/dashboard/admin/approvals",          permission: "permission:read" },
      { title: "Member Approvals",     url: "/dashboard/admin/member-approvals",   permission: "permission:read" },
      { title: "Intercompany Purchasing", url: "/dashboard/admin/supplier-rules", permission: "intercompany:read" },
    ],
  },
  {
    title: "Sponsorship",
    url: "#",
    icon: React.createElement(HandshakeIcon),
    items: [
      { title: "My Requests",  url: "/dashboard/sponsorship",            permission: "sponsorship:read:own" },
      { title: "Checker",      url: "/dashboard/sponsorship/checker",    permission: "sponsorship:check" },
      { title: "Approvals",    url: "/dashboard/sponsorship/approvals",  permission: "sponsorship:approve" },
      { title: "All Sponsorships", url: "/dashboard/sponsorship/all",    permission: "sponsorship:manage" },
    ],
  },
  {
    title: "Profile",
    url: "/dashboard/profile",
    icon: React.createElement(UserIcon),
    items: [
      { title: "My Profile", url: "/dashboard/profile/my-profile" },
    ],
  },
  {
    title: "Help",
    url: "#",
    icon: React.createElement(LifeBuoyIcon),
    items: [
      { title: "Documentation", url: "/dashboard/documentation" },
    ],
  },
  {
    title: "Tools",
    url: "#",
    icon: React.createElement(WrenchIcon),
    items: [
      { title: "Certificate Matcher", url: "/dashboard/tools/certificate-matcher", permission: "permission:read" },
      { title: "Seed Products",       url: "/dashboard/tools/seed-products",       permission: "product:seed"   },
      { title: "PDF Compressor",      url: "/dashboard/tools/pdf-compress",        permission: "permission:read" },
    ],
  },
];

/** Inventory is locked until the company has a named warehouse: one "Set up warehouse" entry, the rest greyed out. */
export function lockInventoryNav(nav: NavGroup[], warehouseReady: boolean, permissions: string[]): NavGroup[] {
  if (warehouseReady) return nav;
  const hint = "Set up a warehouse first (Organization Profile → Warehouses)";
  // Straight to the Warehouses section for whoever can edit the profile; anyone else gets the explanation
  const canSetUp = permissions.includes("*") || permissions.includes("organization-profile:update");
  const url = canSetUp ? "/dashboard/organization/organization-profile#warehouses" : "/dashboard/inventory";
  return nav.map((g) => g.title !== "Inventory" ? g : {
    ...g,
    items: [{ title: "⚠ Set up warehouse", url }, ...g.items.map((i) => ({ ...i, disabled: true, hint }))],
  });
}

export function filterNav(nav: NavGroup[], userPermissions: string[]): NavGroup[] {
  if (userPermissions.includes("*")) return nav;

  const permSet = new Set(userPermissions);
  return nav
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !item.permission || permSet.has(item.permission)),
    }))
    .filter((group) => group.items.length > 0);
}
