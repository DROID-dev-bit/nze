import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Organisationpage } from './organisationpage';

describe('Organisationpage', () => {
  let component: Organisationpage;
  let fixture: ComponentFixture<Organisationpage>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Organisationpage],
    }).compileComponents();

    fixture = TestBed.createComponent(Organisationpage);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
