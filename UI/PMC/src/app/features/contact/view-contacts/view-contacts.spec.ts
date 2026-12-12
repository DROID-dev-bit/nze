import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ViewContacts } from './view-contacts';

describe('ViewContacts', () => {
  let component: ViewContacts;
  let fixture: ComponentFixture<ViewContacts>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ViewContacts],
    }).compileComponents();

    fixture = TestBed.createComponent(ViewContacts);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
