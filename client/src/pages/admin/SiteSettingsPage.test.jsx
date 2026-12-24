import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_SITE_SETTINGS } from '../../../../server/src/validators/siteSettings.js';
import { ToastProvider } from '../../components/Toast.jsx';
import { api } from '../../services/api.js';
import { SiteSettingsPage } from './SiteSettingsPage.jsx';

vi.mock('../../features/auth/permissions.js', () => ({ usePermissions: () => ({ can: () => true, canPage: () => true, owner: true }) }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('reorders the header tabs, and lists one that is not in the saved order last', async () => {
  const defaults = JSON.parse(JSON.stringify(DEFAULT_SITE_SETTINGS));
  const settings = { ...defaults, headerTabs: defaults.headerTabs.slice(0, 3) }; // saved before «طلباتي» and «الشكاوى والمقترحات» existed
  vi.spyOn(api, 'get').mockResolvedValue({ settings, defaults });
  vi.spyOn(api, 'patch').mockResolvedValue({});
  render(
    <ToastProvider>
      <MemoryRouter>
        <SiteSettingsPage />
      </MemoryRouter>
    </ToastProvider>,
  );
  const list = (await screen.findByRole('button', { name: 'قدّم طلباتي' })).closest('ol');
  const names = () => within(list).getAllByRole('listitem').map((li) => li.querySelector('span').textContent);
  expect(names().slice(-2)).toEqual(['طلباتي', 'الشكاوى والمقترحات']);
  expect(screen.getByRole('button', { name: 'قدّم أحذية رجالي' })).toBeDisabled();
  for (let i = 0; i < 2; i += 1) fireEvent.click(screen.getByRole('button', { name: 'قدّم طلباتي' }));
  expect(names().slice(0, 3)).toEqual(['أحذية رجالي', 'طلباتي', 'جدول المقاسات']);
  fireEvent.click(screen.getAllByRole('button', { name: 'حفظ التغييرات' })[0]);
  await waitFor(() => expect(api.patch).toHaveBeenCalled());
  expect(api.patch.mock.calls[0][1].headerTabs.slice(0, 3)).toEqual(['/collections/sneakers-for-men', '/pages/my-orders', '/pages/size-guide']);
});
