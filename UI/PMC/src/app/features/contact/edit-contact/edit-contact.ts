import { CommonModule } from '@angular/common';
import { Component, effect, inject, input, output, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ContactRequest, ContactResponse } from '../models/contact.model';
import { Contactservice } from '../services/contactservice';

@Component({
  selector: 'app-edit-contact',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './edit-contact.html',
})
export class EditContact {
  private readonly contactService = inject(Contactservice);
  private static readonly GUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  readonly isSaving = signal<boolean>(false);
  readonly updated = output<ContactResponse>();
  readonly isOpen = input<boolean>(false);
  readonly contact = input<ContactResponse | null>(null);

  readonly closed = output<void>();
  readonly saved = output<{ id: string; payload: ContactRequest }>();

  readonly editForm;

  constructor(private readonly fb: FormBuilder) {
    this.editForm = this.fb.nonNullable.group({
      id: [{ value: '', disabled: true }, Validators.required],
      department: ['', Validators.required],
      division: ['', Validators.required],
      name: ['', Validators.required],
      designation: ['', Validators.required],
      contactNo: ['', Validators.required],
      emailId: ['', [Validators.required, Validators.email]],
      address: ['', Validators.required],
    });

    effect(() => {
      const current = this.contact();
      const open = this.isOpen();

      if (open && current) {
        this.editForm.reset({
          id: current.id ?? '',
          department: current.department ?? '',
          division: current.division ?? '',
          name: current.name ?? '',
          designation: current.designation ?? '',
          contactNo: current.contactNo ?? '',
          emailId: current.emailId ?? '',
          address: this.formatAddress(current.address ?? ''),
        });
      }
    });
  }

  onCancel(): void {
    this.closed.emit();
  }

  onSubmit(): void {
    if (this.isSaving()) {
      return;
    }

    const raw = this.editForm.getRawValue();
    const id = raw.id.trim();

    if (!id) {
      console.error('Cannot update contact: missing id', raw);
      return;
    }

    const payload = this.buildPayload(raw);

    this.isSaving.set(true);
    this.saved.emit({ id, payload });

    this.contactService.updateContact(id, payload).subscribe({
      next: (res: ContactResponse | null) => {
        this.updated.emit({ ...payload, ...(res ?? {}), id: res?.id ?? id });
        this.closed.emit();
      },
      error: (err: unknown) => {
        console.error('Failed to update contact:', err);
      },
      complete: () => {
        this.isSaving.set(false);
      },
    });
  }

  private buildPayload(raw: ReturnType<typeof this.editForm.getRawValue>): ContactRequest {
    return {
      department: raw.department.trim(),
      division: raw.division.trim(),
      name: raw.name.trim(),
      designation: raw.designation.trim(),
      contactNo: raw.contactNo.trim(),
      emailId: raw.emailId.trim(),
      address: this.formatAddress(raw.address),
    };
  }

  private formatAddress(value: string): string {
    return value
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\r\n?/g, '\n')
      .split(',')
      .flatMap((part) => part.split('\n'))
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .filter((line) => line.length > 0)
      .join('\n');
  }
}