import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DepartmentHelpModal } from './department-help-modal';

describe('DepartmentHelpModal', () => {
  let component: DepartmentHelpModal;
  let fixture: ComponentFixture<DepartmentHelpModal>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DepartmentHelpModal],
    }).compileComponents();

    fixture = TestBed.createComponent(DepartmentHelpModal);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
