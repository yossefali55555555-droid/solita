import { DEFAULT_STOREFRONT_ORIGIN, getConfig } from '../config/env.js';
import { AppSetting } from '../models/index.js';

/** Feature 4: the owner's switch for the customer's page, and where that page is. */
const KEY = 'complaints';

export async function getComplaintSettings() {
  const doc = await AppSetting.findOne({ key: KEY }).select('customerPage').lean();
  return { customerPage: Boolean(doc?.customerPage) };
}

export async function updateComplaintSettings({ customerPage }) {
  await AppSetting.updateOne({ key: KEY }, { $set: { customerPage } }, { upsert: true });
  return getComplaintSettings();
}

/** The page's address, or null while it is off. A trial works before the page is opened to everyone. */
export async function complaintsPage(isTest = false) {
  if (!isTest && !(await getComplaintSettings()).customerPage) return null;
  return `${getConfig().storefrontOrigins[0] || DEFAULT_STOREFRONT_ORIGIN}/pages/complaints`;
}

/** The follow-up link of one complaint. It only fills in the number: the page still asks for his phone or email. */
export async function followLink(c) {
  const page = await complaintsPage(c.isTest);
  return page && `${page}#n=${c.number}`;
}
