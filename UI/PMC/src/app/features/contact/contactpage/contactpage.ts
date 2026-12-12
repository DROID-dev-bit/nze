import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Contactservice } from '../services/contactservice';
import { EditContact } from '../edit-contact/edit-contact';
import { Contact, ContactRequest, ContactResponse } from '../models/contact.model';
import { ContactHelpModal } from '../help/contact-help-modal/contact-help-modal';
import { DepartmentHelpModal } from '../help/department-help-modal/department-help-modal';
import { DepartmentRequest, ViewedDepartmentInfo } from '../models/department.model';
import { ViewDepartment } from '../view-department/view-department';
import { EditDepartment, EditDepartmentInfo } from '../edit-department/edit-department';

export type ActionStatus = 'idle' | 'success' | 'error';

@Component({
  selector: 'app-contactpage',
  imports: [
    FormsModule,
    EditContact,
    ContactHelpModal,
    DepartmentHelpModal,
    ViewDepartment,
    EditDepartment,
  ],
  templateUrl: './contactpage.html',
  styleUrl: './contactpage.css',
})
export class Contactpage implements OnInit, OnDestroy {
  private readonly contactService = inject(Contactservice);
  readonly isViewDepartmentModalOpen = signal<boolean>(false);
  readonly isEditDepartmentModalOpen = signal<boolean>(false);
  readonly viewedDepartment = signal<ViewedDepartmentInfo | null>(null);
  readonly editingDepartmentInfo = signal<EditDepartmentInfo | null>(null);
  readonly isEditModalOpen = signal<boolean>(false);
  readonly selectedContact = signal<ContactResponse | null>(null);
  readonly isDepartmentHelpModalOpen = signal<boolean>(false);
  readonly isContactHelpModalOpen = signal<boolean>(false);
  readonly isViewingDepartment = signal<boolean>(false);

  selectedDeptSerial = signal<number | ''>('');
  isLoadingDepartments = signal<boolean>(false);
  serialNumbers = signal<number[]>(Array.from({ length: 50 }, (_, i) => i + 1));

  addDeptStatus = signal<ActionStatus>('idle');
  addContactStatus = signal<ActionStatus>('idle');
  deleteStatus = signal<'success' | 'error' | null>(null);

  departments = signal<string[]>([]);
  contacts = signal<ContactResponse[]>([]);

  selectedDepartment = signal<string>('');
  addressInput = signal<string>('');
  departmentInput = signal<string>('');
  divisionInput = signal<string>('');
  nameInput = signal<string>('');
  designationInput = signal<string>('');
  contactNoInput = signal<string>('');
  emailIdInput = signal<string>('');
  noteInput = signal<string>('');

  private deptStatusTimer: ReturnType<typeof setTimeout> | null = null;
  private contactStatusTimer: ReturnType<typeof setTimeout> | null = null;
  private deleteStatusTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    this.loadDepartments();
  }

  ngOnDestroy(): void {
    this.clearTimer(this.deptStatusTimer);
    this.clearTimer(this.contactStatusTimer);
    this.clearTimer(this.deleteStatusTimer);
  }

  openViewDepartmentModal(): void {
    this.isViewDepartmentModalOpen.set(true);
  }

  closeViewDepartmentModal(): void {
    this.isViewDepartmentModalOpen.set(false);
    this.viewedDepartment.set(null);
  }

  openEditDepartmentModal(): void {
  const rawSerial = this.selectedDeptSerial();
  const slno = Number(rawSerial);

  if (!rawSerial || isNaN(slno) || slno <= 0) {
    this.setAddDeptStatus('error');
    return;
  }

  this.isLoadingDepartments.set(true);

  this.contactService.getDepartmentBySerial(slno).subscribe({
    next: (res: any) => {
      const deptObj =
        res?.data && typeof res.data === 'object' ? res.data : res;

      const deptName = String(
        deptObj?.departmentName ??
          deptObj?.departmentname ??
          deptObj?.DepartmentName ??
          deptObj?.name ??
          ''
      ).trim();

      const resolvedSlNo =
        deptObj?.slNo !== undefined && deptObj?.slNo !== null
          ? Number(deptObj.slNo)
          : slno;

      this.editingDepartmentInfo.set({
        id: deptObj?.id ?? deptObj?.Id,
        slNo: resolvedSlNo,
        departmentName: deptName,
      });

      this.isEditDepartmentModalOpen.set(true);
      this.isLoadingDepartments.set(false);
    },
    error: (err: unknown) => {
      console.error('Failed to load department for editing:', err);
      this.setAddDeptStatus('error');
      this.isLoadingDepartments.set(false);
    },
  });
}

  closeEditDepartmentModal(): void {
    this.isEditDepartmentModalOpen.set(false);
    this.editingDepartmentInfo.set(null);
  }

  openDepartmentHelpModal(): void {
    this.isDepartmentHelpModalOpen.set(true);
  }

  closeDepartmentHelpModal(): void {
    this.isDepartmentHelpModalOpen.set(false);
  }

  openContactHelpModal(): void {
    this.isContactHelpModalOpen.set(true);
  }

  closeContactHelpModal(): void {
    this.isContactHelpModalOpen.set(false);
  }

  onEdit(contact: ContactResponse): void {
    this.selectedContact.set(contact);
    this.isEditModalOpen.set(true);
  }

  onCloseEditModal(): void {
    this.isEditModalOpen.set(false);
    this.selectedContact.set(null);
  }

  onContactUpdated(updatedContact: ContactResponse): void {
    const targetId = String(this.extractId(updatedContact) ?? '').trim();
    if (!targetId) {
      return;
    }

    this.contacts.update((list) =>
      list.map((item) =>
        String(this.extractId(item) ?? '').trim() === targetId
          ? { ...item, ...updatedContact }
          : item
      )
    );
    this.onCloseEditModal();
  }

  onSaveEditedContact({ id, payload }: { id: string; payload: ContactRequest }): void {
    this.contactService.updateContact(id, payload).subscribe({
      next: (updated: ContactResponse) => {
        this.onContactUpdated({ ...payload, ...updated, id: updated?.id ?? id });
      },
      error: (err: unknown) => {
        console.error('Failed to update contact:', err);
      },
    });
  }

  addDepartment(): void {
    const slno = this.selectedDeptSerial();

    if (slno === '' || Number(slno) <= 0) {
      this.setAddDeptStatus('error');
      return;
    }

    const deptName = this.departmentInput().trim();

    if (!deptName) {
      this.setAddDeptStatus('error');
      return;
    }

    const alreadyExists = this.departments().some(
      (d) => d.toLowerCase() === deptName.toLowerCase()
    );
    if (alreadyExists) {
      this.setAddDeptStatus('error');
      return;
    }

    const request: DepartmentRequest = {
      slNo: Number(slno),
      departmentname: deptName,
    };

    this.contactService.addDepartment(request).subscribe({
      next: () => {
        this.departmentInput.set('');
        this.selectedDeptSerial.set('');
        this.setAddDeptStatus('success');
        this.loadDepartments();
      },
      error: (err) => {
        console.error('Add department failed:', err);
        this.setAddDeptStatus('error');
      },
    });

    this.isViewingDepartment.set(false);
  }

  loadDepartments(): void {
    this.isLoadingDepartments.set(true);
    this.selectedDeptSerial.set('');

    this.contactService.getDepartmentList().subscribe({
      next: (res: any) => {
        const rawList = Array.isArray(res)
          ? res
          : res?.data ?? res?.departments ?? [];

        const names = rawList
          .map((d: any) =>
            typeof d === 'string'
              ? d
              : d?.departmentName ?? d?.departmentname ?? d?.DepartmentName ?? d?.name
          )
          .filter((name: unknown): name is string => typeof name === 'string')
          .map((name: string) => name.trim())
          .filter((name: string) => name.length > 0);

        this.departments.set(names);
        this.isLoadingDepartments.set(false);
        this.loadContacts();
      },
      error: (err: unknown) => {
        console.error('Failed to load departments:', err);
        this.isLoadingDepartments.set(false);
        this.loadContacts();
      },
    });
  }

  viewDepartment(): void {
    const rawSerial = this.selectedDeptSerial();
    const slno = Number(rawSerial);

    if (!rawSerial || isNaN(slno) || slno <= 0) {
      this.setAddDeptStatus('error');
      return;
    }

    this.isLoadingDepartments.set(true);

    this.contactService.getDepartmentBySerial(slno).subscribe({
      next: (res: any) => {
        const deptObj =
          res?.data && typeof res.data === 'object' ? res.data : res;

        const deptName = String(
          deptObj?.departmentName ??
            deptObj?.departmentname ??
            deptObj?.DepartmentName ??
            deptObj?.name ??
            ''
        ).trim();

        const resolvedSlNo =
          deptObj?.slNo !== undefined && deptObj?.slNo !== null
            ? Number(deptObj.slNo)
            : slno;

        this.viewedDepartment.set({
          id: deptObj?.id ?? deptObj?.Id,
          slNo: resolvedSlNo,
          departmentName: deptName,
        });

        // Open modal and stop loading
        this.isViewDepartmentModalOpen.set(true);
        this.isLoadingDepartments.set(false);
      },
      error: (err: unknown) => {
        console.error('Failed to view department:', err);
        this.setAddDeptStatus('error');
        this.isLoadingDepartments.set(false);
      },
    });
  }

  deleteDepartments(): void {
    const confirmed = window.confirm(
      'Are you sure you want to delete all departments? This action cannot be undone.'
    );

    if (!confirmed) {
      return;
    }

    this.contactService.deleteDepartments().subscribe({
      next: () => {
        this.departments.set([]);
        this.selectedDepartment.set('');
        this.setDeleteStatus('success');
      },
      error: (err) => {
        console.error('Failed to delete departments:', err);
        this.setDeleteStatus('error');
      },
    });
  }

  loadContacts(): void {
    this.contactService.getContactList().subscribe({
      next: (res: any) => {
        const rawList: ContactResponse[] = Array.isArray(res)
          ? res
          : res?.data ?? res?.contacts ?? res?.contactList ?? [];

        const rankMap = this.buildDepartmentRankMap();

        const sortedList = [...rawList].sort((a: any, b: any) => {
          const deptA = this.extractDepartmentName(a);
          const deptB = this.extractDepartmentName(b);

          const rankA = rankMap.get(deptA) ?? Number.MAX_SAFE_INTEGER;
          const rankB = rankMap.get(deptB) ?? Number.MAX_SAFE_INTEGER;

          if (rankA !== rankB) {
            return rankA - rankB;
          }

          return deptA.localeCompare(deptB);
        });

        this.contacts.set(sortedList);
      },
      error: (err: unknown) => {
        console.error('Failed to load contacts:', err);
      },
    });
  }

  addContact(): void {
    const dept = this.selectedDepartment().trim();

    if (!dept || dept === 'Select department') {
      this.setAddContactStatus('error');
      return;
    }

    const division = this.divisionInput().trim();
    const name = this.nameInput().trim();
    const designation = this.designationInput().trim();
    const contactNo = this.contactNoInput().trim();
    const emailId = this.emailIdInput().trim();
    const address = this.normalizeMultiline(this.addressInput());

    if (!name && !contactNo && !emailId) {
      this.setAddContactStatus('error');
      return;
    }

    const payload: Contact = {
      department: dept,
      division,
      name,
      designation,
      contactNo,
      emailId,
      address,
    };

    const tempContact = { ...payload } as ContactResponse;
    this.contacts.update((list) => [...list, tempContact]);

    this.divisionInput.set('');
    this.nameInput.set('');
    this.designationInput.set('');
    this.contactNoInput.set('');
    this.emailIdInput.set('');
    this.addressInput.set('');
    this.noteInput.set('');

    this.contactService.addContact(payload).subscribe({
      next: (res: ContactResponse | any) => {
        const createdId = this.extractId(res);
        const responseObj =
          res?.data && typeof res.data === 'object'
            ? res.data
            : typeof res === 'object' && res !== null
              ? res
              : {};

        const savedContact: ContactResponse = {
          ...payload,
          ...responseObj,
          id: createdId ?? this.extractId(responseObj),
        };

        this.contacts.update((list) =>
          list.map((item) => (item === tempContact ? savedContact : item))
        );

        this.setAddContactStatus('success');
      },
      error: (err) => {
        console.error('Add contact failed:', err);
        this.contacts.update((list) => list.filter((item) => item !== tempContact));
        this.setAddContactStatus('error');
      },
    });
  }

  onDelete(contact?: ContactResponse): void {
    const rawId = this.extractId(contact);

    if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
      console.error('Cannot delete contact: missing id', contact);
      return;
    }

    const id = String(rawId).trim();

    this.contactService.deleteContact(id).subscribe({
      next: () => {
        this.contacts.update((list) =>
          list.filter((item) => String(this.extractId(item) ?? '').trim() !== id)
        );
      },
      error: (err: unknown) => {
        console.error('Failed to delete contact:', err);
      },
    });
  }

  protected formatAddressLines(value: string | null | undefined): string[] {
    if (!value) {
      return [];
    }

    return value
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\r\n?/g, '\n')
      .replace(/\s+(No:\s*)/g, '\n$1')
      .replace(/(Ittamadu,)\s+/gi, '$1\n')
      .replace(/\s+(Phone:\s*)/g, '\n$1')
      .replace(/\s+(Email\s*:)/gi, '\n$1')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  private buildDepartmentRankMap(): Map<string, number> {
    const deptOrder = (this.departments() ?? [])
      .map((d: any) =>
        typeof d === 'string'
          ? d
          : d?.name ?? d?.departmentName ?? d?.deptName ?? ''
      )
      .map((name: string) => name.trim().toLowerCase())
      .filter(Boolean);

    return new Map<string, number>(deptOrder.map((name, idx) => [name, idx]));
  }

  private extractDepartmentName(item: any): string {
    return String(
      item?.departmentName ??
        item?.deptName ??
        item?.department?.name ??
        item?.department ??
        ''
    )
      .trim()
      .toLowerCase();
  }

  private extractId(item: any): string | number | undefined {
    return item?.id ?? item?.Id ?? item?._id ?? item?.data?.id;
  }

  private normalizeMultiline(value: string): string {
    return value
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .join('\n')
      .trim();
  }

  private setAddDeptStatus(status: ActionStatus, clearAfterMs = 3000): void {
    this.deptStatusTimer = this.setTimedStatus(
      this.addDeptStatus,
      status,
      'idle',
      clearAfterMs,
      this.deptStatusTimer
    );
  }

  private setAddContactStatus(status: ActionStatus, clearAfterMs = 3000): void {
    this.contactStatusTimer = this.setTimedStatus(
      this.addContactStatus,
      status,
      'idle',
      clearAfterMs,
      this.contactStatusTimer
    );
  }

  private setDeleteStatus(status: 'success' | 'error', clearAfterMs = 3000): void {
    this.deleteStatusTimer = this.setTimedStatus(
      this.deleteStatus,
      status,
      null,
      clearAfterMs,
      this.deleteStatusTimer
    );
  }

  private setTimedStatus<T>(
    targetSignal: { set: (val: T) => void },
    value: T,
    resetValue: T,
    clearAfterMs: number,
    existingTimer: ReturnType<typeof setTimeout> | null
  ): ReturnType<typeof setTimeout> | null {
    targetSignal.set(value);
    this.clearTimer(existingTimer);

    if (value !== resetValue && clearAfterMs > 0) {
      return setTimeout(() => {
        targetSignal.set(resetValue);
      }, clearAfterMs);
    }

    return null;
  }

  private clearTimer(timer: ReturnType<typeof setTimeout> | null): void {
    if (timer) {
      clearTimeout(timer);
    }
  }
  onSaveDepartment(updatedDept: EditDepartmentInfo): void {
  const updatedName = updatedDept.departmentName.trim();
  if (!updatedName) {
    return;
  }

  // Update local department list if present, then reload from backend
  this.departments.update((list) =>
    list.map((dept, index) =>
      index + 1 === updatedDept.slNo ? updatedName : dept
    )
  );

  this.closeEditDepartmentModal();
  this.loadDepartments();
}
}