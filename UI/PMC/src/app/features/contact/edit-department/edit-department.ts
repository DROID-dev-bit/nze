import { Component, effect, inject, input, output } from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Contactservice } from '../services/contactservice';
import { DepartmentRequest } from '../models/department.model';

export interface EditDepartmentInfo {
  id?: string | number;
  slNo: number;
  departmentName: string;
}

@Component({
  imports: [ReactiveFormsModule],
  selector: 'app-edit-department',
  styleUrl: './edit-department.css',
  templateUrl: './edit-department.html',
})
export class EditDepartment {

  private fb = inject(FormBuilder);


 private readonly contactService = inject(Contactservice);

 isSubmitting = false;
errorMessage = '';

  isOpen = input(false);

  departmentData = input<EditDepartmentInfo | null>(null);

  closeModal = output<void>();
  saveDepartment = output<EditDepartmentInfo>();

  departmentForm: FormGroup = this.fb.group({
    id: [undefined],
    slNo: [0, [Validators.required, Validators.min(1)]],
    departmentName: ['', [Validators.required, Validators.maxLength(100)]],
  });

  constructor() {
    effect(() => {
      const open = this.isOpen();
      const data = this.departmentData();

      if (open) {
        this.departmentForm.reset({
          id: data?.id,
          slNo: data?.slNo ?? 0,
          departmentName: data?.departmentName ?? '',
        });
      }
    });
  }

  
onSubmit(): void {
  if (this.departmentForm.invalid || this.isSubmitting) {
    this.departmentForm.markAllAsTouched();
    return;
  }

  const raw = this.departmentForm.getRawValue();
  const payload: DepartmentRequest = {    
    slNo: Number(raw.slNo),
    departmentname: String(raw.departmentName).trim(),
  };

  this.isSubmitting = true;
  this.errorMessage = '';

  this.contactService.saveDepartment(payload).subscribe({
    next: (savedDepartment: any) => {
      const item = savedDepartment?.data ?? savedDepartment;
      const mapped: EditDepartmentInfo = {
        id: item?.id ?? raw.id,
        slNo: Number(item?.slNo ?? payload.slNo),
        departmentName: String(item?.departmentName ?? item?.departmentname ?? payload.departmentname),
      };
      this.isSubmitting = false;
      this.saveDepartment.emit(mapped);
      this.closeModal.emit();
    },
    error: (err) => {
      this.isSubmitting = false;
      this.errorMessage = err?.error?.message ?? 'Failed to save department. Please try again.';
    },
  });
}
  onClose(): void {
    this.closeModal.emit();
  }
}