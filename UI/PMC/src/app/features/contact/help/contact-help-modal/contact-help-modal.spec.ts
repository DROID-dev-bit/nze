import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ContactHelpModal } from './contact-help-modal';

describe('ContactHelpModal', () => {
  let component: ContactHelpModal;
  let fixture: ComponentFixture<ContactHelpModal>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ContactHelpModal],
    }).compileComponents();

    fixture = TestBed.createComponent(ContactHelpModal);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
