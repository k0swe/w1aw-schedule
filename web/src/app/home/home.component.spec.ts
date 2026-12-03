import { ComponentFixture, TestBed } from '@angular/core/testing';

import { HomeComponent } from './home.component';

describe('HomeComponent', () => {
  let component: HomeComponent;
  let fixture: ComponentFixture<HomeComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HomeComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(HomeComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('links Colorado operators to their event guidance alongside the coordinator instructions', () => {
    const link: HTMLAnchorElement = fixture.nativeElement.querySelector(
      'a[href="https://colorado-arrl.us/w1aw-0-colorado-operators-wanted/"]',
    );
    expect(link.textContent).toContain('Colorado ARRL');
    expect(link.closest('p')?.textContent).toContain(
      'contact your event coordinator',
    );
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
