import { Component, input, output } from '@angular/core';

@Component({
  imports: [],
  selector: 'app-department-help-modal',
  styleUrl: './department-help-modal.css',
  templateUrl: './department-help-modal.html',
})
export class DepartmentHelpModal {

   readonly isOpen = input<boolean>(false);
  readonly closed = output<void>();

  onClose(): void {
    this.closed.emit();
  }
}
