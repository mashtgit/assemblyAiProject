import { useEffect, useState, type FormEvent } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "../../../../theme";
import { crmApi } from "../../api";
import { getTemplateUi } from "../../../templates";
import type { Business, Contact } from "../../types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
const emptyContact = { firstName: "", lastName: "", phone: "", note: "" };

export default function ContactsTab({ business }: { business: Business }) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Contact | null>(null);
  const [draft, setDraft] = useState(emptyContact);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoaded(false);
    setError("");
    crmApi.listContacts(business.id, query)
      .then((result) => {
        if (!active) return;
        setContacts(result.contacts);
        setLoaded(true);
      })
      .catch((e) => { if (active) setError(String((e as Error).message)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [business.id, query, refresh]);

  function edit(contact: Contact) {
    setEditing(contact);
    setDraft({ firstName: contact.firstName, lastName: contact.lastName ?? "", phone: contact.phone, note: contact.note ?? "" });
    setFormError("");
  }

  function reset() {
    setEditing(null);
    setDraft(emptyContact);
    setFormError("");
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError("");
    const data = {
      firstName: draft.firstName.trim(),
      lastName: draft.lastName.trim() || null,
      phone: draft.phone.trim(),
      note: draft.note.trim() || null,
    };
    try {
      if (editing) await crmApi.updateContact(business.id, editing.id, data);
      else await crmApi.createContact(business.id, data);
      reset();
      setRefresh((value) => value + 1);
    } catch (e) {
      setFormError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  async function remove(contact: Contact) {
    if (!confirm(`Delete contact ${contact.name}?`)) return;
    setError("");
    try {
      await crmApi.deleteContact(business.id, contact.id);
      setContacts((current) => current.filter((item) => item.id !== contact.id));
      if (editing?.id === contact.id) reset();
    } catch (e) {
      setError(String((e as Error).message));
    }
  }

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="mb-4 font-semibold">{editing ? `Edit ${editing.name}` : "New contact"}</h2>
        {formError && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{formError}</div>}
        <form onSubmit={save}>
          <div className="grid gap-3 md:grid-cols-2">
            <input aria-label="Contact first name" required maxLength={100} value={draft.firstName} onChange={(e) => setDraft({ ...draft, firstName: e.target.value })} className={inputClass} placeholder="First name" />
            <input aria-label="Contact last name" maxLength={100} value={draft.lastName} onChange={(e) => setDraft({ ...draft, lastName: e.target.value })} className={inputClass} placeholder="Last name (optional)" />
            <input aria-label="Contact phone" required value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} className={inputClass} placeholder="Phone, e.g. +380501234567" />
            <textarea aria-label="Contact note" value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} className={`${inputClass} md:col-span-2`} placeholder="Note (optional)" rows={2} />
          </div>
          <div className="mt-4 flex gap-2">
            <Button type="submit" size="sm" loading={saving}>{editing ? "Save contact" : "Create contact"}</Button>
            {editing && <Button type="button" size="sm" variant="secondary" onClick={reset}>Cancel</Button>}
          </div>
        </form>
        {editing && (getTemplateUi(business.industry)?.contactSections ?? []).map((Section, index) => (
          <Section key={index} business={business} contact={editing} />
        ))}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <form className="mb-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()); }}>
          <input aria-label="Search contacts" value={search} onChange={(e) => setSearch(e.target.value)} className={inputClass} placeholder="Search by name or phone" />
          <Button type="submit" size="sm" variant="secondary">Search</Button>
        </form>
        {loading && <p className="text-sm text-slate-400">Loading contacts...</p>}
        {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
        {loaded && !error && contacts.length === 0 && <p className="text-sm text-slate-400">No contacts found</p>}
        {loaded && contacts.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-slate-200 text-left text-slate-500"><th className="py-2 pr-4 font-medium">Name</th><th className="py-2 pr-4 font-medium">Phone</th><th className="py-2 pr-4 font-medium">Note</th><th className="py-2 font-medium">Actions</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {contacts.map((contact) => (
                  <tr key={contact.id}>
                    <td className="py-3 pr-4 font-medium">{contact.name}</td>
                    <td className="py-3 pr-4">{contact.phone}</td>
                    <td className="max-w-xs truncate py-3 pr-4 text-slate-500">{contact.note || "—"}</td>
                    <td className="py-3">
                      <div className="flex gap-1">
                        <Button type="button" size="sm" variant="ghost" onClick={() => edit(contact)}><Pencil className="h-4 w-4" aria-hidden="true" /> Edit</Button>
                        <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${contact.name}`} onClick={() => void remove(contact)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
