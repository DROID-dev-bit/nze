import { Component, input, output } from '@angular/core';

export interface ViewedDepartmentInfo {
  id?: string | number;
  slNo: number;
  departmentName: string;
}

@Component({
  selector: 'app-view-department',
  standalone: true,
  templateUrl: './view-department.html',
  styleUrl: './view-department.css',
})
export class ViewDepartment {
  readonly isOpen = input<boolean>(false);
  readonly department = input<ViewedDepartmentInfo | null>(null);
  readonly closed = output<void>();

   onClose(): void {
    this.closed.emit();
  }
}