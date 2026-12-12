import { Component, input, output } from '@angular/core';

@Component({
  imports: [],
  selector: 'app-contact-help-modal',
  styleUrl: './contact-help-modal.css',
  templateUrl: './contact-help-modal.html',
})
export class ContactHelpModal {
   readonly isOpen = input<boolean>(false);
  readonly closed = output<void>();

  onClose(): void {
    this.closed.emit();
  }
}
